import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { isDataMap } from "../core/evaluate/data.ts";
import { parseSource, readSource, sourceToData } from "../core/evaluate/load.ts";
import { BEYOND_SPEC } from "../core/expr/limits.ts";
import {
  applyChanges,
  build,
  type DataMap,
  type EvalResult,
  EvalError,
  evaluate,
  type Issue,
  type ReadFile,
  validate,
} from "../core/index.ts";
import { dumpYaml, type Flow } from "./yaml.ts";

const USAGE = `usage:
  madori evaluate <src> [out] [--param name=value ...]
  madori evaluate --changes <changes> [out]
  madori validate <doc> [<doc> ...]
  madori build <doc> [out]`;

class UsageError extends Error {}

type Invocation =
  | { readonly command: "help" }
  | { readonly command: "evaluate"; readonly src: string; readonly out: string | undefined; readonly params: ReadonlyMap<string, string> }
  | { readonly command: "changes"; readonly src: string; readonly out: string | undefined }
  | { readonly command: "validate"; readonly paths: readonly string[] }
  | { readonly command: "build"; readonly src: string; readonly out: string | undefined };

// The whole command line is read before anything runs, so a usage error writes nothing. After the command,
// every argument that starts with "-" is an option, and a path that starts with "-" is written ./-name.
function parseArgs(argv: readonly string[]): Invocation {
  if (argv.includes("--help") || argv.includes("-h")) return { command: "help" };
  const [command, ...args] = argv;
  switch (command) {
    case "evaluate": {
      if (args[0] === "--changes") {
        const [src, out, ...extra] = positionals(args.slice(1), "evaluate --changes");
        if (src === undefined || extra.length > 0) throw new UsageError("evaluate --changes takes <changes> [out]");
        return { command: "changes", src, out };
      }
      // A Map, so that names such as __proto__ reach the evaluator like any other.
      const params = new Map<string, string>();
      const rest: string[] = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] !== "--param") {
          rest.push(args[i]!);
          continue;
        }
        const pair = args[++i];
        const eq = pair?.indexOf("=") ?? -1;
        if (pair === undefined || eq < 1) throw new UsageError("--param needs name=value");
        const name = pair.slice(0, eq);
        if (params.has(name)) throw new UsageError(`--param ${name} is given more than once`);
        params.set(name, pair.slice(eq + 1));
      }
      const [src, out, ...extra] = positionals(rest, "evaluate");
      if (src === undefined || extra.length > 0) throw new UsageError("evaluate takes <src> [out]");
      return { command: "evaluate", src, out, params };
    }
    case "validate": {
      const paths = positionals(args, "validate");
      if (paths.length === 0) throw new UsageError("validate takes <doc> [<doc> ...]");
      return { command: "validate", paths };
    }
    case "build": {
      const [src, out, ...extra] = positionals(args, "build");
      if (src === undefined || extra.length > 0) throw new UsageError("build takes <doc> [out]");
      return { command: "build", src, out };
    }
    default:
      throw new UsageError(command === undefined ? "no command given" : `unknown command ${command}`);
  }
}

// `args` with no option left in it, or a usage error naming the first one.
function positionals(args: readonly string[], command: string): readonly string[] {
  for (const a of args) {
    if (a === "--param") throw new UsageError(`--param does not apply to ${command}`);
    if (a === "--changes") throw new UsageError("--changes comes right after evaluate");
    if (a.startsWith("-")) throw new UsageError(`unknown option ${a} (${optionHint(a)})`);
  }
  return args;
}

interface Reader {
  readonly readFile: ReadFile;
  // Every path the command read, so that its output never replaces one of them.
  readonly paths: readonly string[];
}

function reader(): Reader {
  const paths: string[] = [];
  const readFile: ReadFile = (path) => {
    paths.push(path);
    try {
      return readFileSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw err;
    }
  };
  return { readFile, paths };
}

// `<dir>/<name>.<ext>` -> `<name>` without `strip`, as Python's `Path.stem.replace(strip, "")`.
function stem(path: string, strip: string): string {
  const name = basename(path);
  return name.slice(0, name.length - extname(name).length).replaceAll(strip, "");
}

function writeYaml(path: string, header: string, data: unknown, flow: Flow, inputs: Reader): void {
  let text: string;
  try {
    text = `# ${header} Do not edit by hand.\n${dumpYaml(data, flow)}`;
  } catch (err) {
    // A document within every limit of the core can still write more characters than a JavaScript
    // string holds, and `yaml` then throws RangeError. The documents it writes are at most 256 deep,
    // so no other RangeError comes from here.
    if (err instanceof RangeError) {
      throw new EvalError("EVL-06", [], `the output is larger than this implementation can write (${BEYOND_SPEC})`);
    }
    throw err;
  }
  writeOutput(path, text, inputs.paths);
  console.log(`-> ${path}`);
}

function optionHint(arg: string): string {
  if (arg.startsWith("--param=")) return "write --param name=value, with a space";
  if (arg === "-" || arg === "--") return "- is not standard input or output, and -- does not end the options";
  return `a path that starts with - is written ./${arg}`;
}

// Hard links have different real paths, so files are compared by device and inode.
function sameFile(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a), statSync(b)];
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

function realpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

// Creates the missing directories above `path` and writes it through a temporary file renamed into place
// (renamed onto the link's target when `path` is a symbolic link), so a write that fails midway, such as on
// a full disk, leaves neither a partial output nor a directory it created.
function writeOutput(path: string, text: string, inputs: readonly string[]): void {
  const input = inputs.find((p) => sameFile(p, path));
  if (input !== undefined) throw new Error(`cannot write ${path}: it is the input ${input}`);
  const final = realpath(path) ?? resolve(path);
  const temp = join(dirname(final), `.${basename(final)}.${process.pid}.tmp`);
  const created: string[] = [];
  try {
    const missing: string[] = [];
    for (let d = dirname(final); !existsSync(d); d = dirname(d)) missing.unshift(d);
    for (const d of missing) {
      mkdirSync(d);
      created.push(d);
    }
    writeFileSync(temp, text);
    renameSync(temp, final);
  } catch (err) {
    try {
      unlinkSync(temp);
    } catch {}
    for (const d of created.reverse()) {
      try {
        rmdirSync(d);
      } catch {}
    }
    throw new Error(`cannot write ${path}: ${describe(err)}`);
  }
}

function readDocument(path: string, { readFile }: Reader): DataMap {
  const doc = sourceToData(parseSource(readSource(readFile, path, "EVL-09", [], "the document"), []), []);
  if (!isDataMap(doc)) throw new EvalError("SCH-01", [], `${path} is not a YAML mapping`);
  return doc;
}

function reportEvalError(r: EvalResult & { ok: false }): number {
  console.error(`evaluation error: ${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return 1;
}

function evaluateCommand(src: string, out: string | undefined, params: ReadonlyMap<string, string>): number {
  const inputs = reader();
  const r = evaluate(src, { readFile: inputs.readFile, params: Object.fromEntries(params) });
  if (!r.ok) return reportEvalError(r);
  const dst = out ?? join(dirname(src), "build", `${stem(src, ".src")}.resolved.yaml`);
  writeYaml(dst, `Resolved document of ${basename(src)}, written by the evaluator.`, r.doc, "numbers-up-to-4", inputs);
  return 0;
}

function changesCommand(src: string, out: string | undefined): number {
  const inputs = reader();
  const r = applyChanges(src, { readFile: inputs.readFile });
  if (!r.ok) return reportEvalError(r);
  const dst = out ?? join(dirname(src), "build", `${stem(src, ".changes")}.resolved.yaml`);
  writeYaml(dst, `Resolved document from applying ${basename(src)}, written by the evaluator.`, r.doc, "numbers-up-to-4", inputs);
  return 0;
}

const count = (items: Issue[], severity: Issue["severity"]) => items.filter((i) => i.severity === severity).length;

function validateCommand(paths: readonly string[]): number {
  let failed = 0;
  for (const path of paths) {
    let items: Issue[];
    try {
      items = validate(readDocument(path, reader())).items;
    } catch (err) {
      console.log(`${path}: ${describe(err)}`);
      failed++;
      continue;
    }
    const errors = count(items, "error");
    console.log(`${path}: ${errors} errors, ${count(items, "warning")} warnings, ${count(items, "info")} info`);
    for (const i of items) console.log(`  ${i.severity} ${i.code} ${i.message}`);
    if (errors > 0) failed++;
  }
  return failed > 0 ? 1 : 0;
}

function buildCommand(src: string, out: string | undefined): number {
  const inputs = reader();
  const r = build(readDocument(src, inputs), { source: basename(src) });
  if (!r.ok) {
    console.error(`${src}: cannot build a document with validation errors (see madori validate)`);
    for (const i of r.items) console.error(`  ${i.severity} ${i.code} ${i.message}`);
    return 1;
  }
  const dir = basename(dirname(src)) === "build" ? dirname(src) : join(dirname(src), "build");
  const dst = out ?? join(dir, `${stem(src, ".resolved")}.build.yaml`);
  writeYaml(dst, `Build output of ${basename(src)}, written by the builder.`, r.result, "scalars-up-to-12", inputs);
  return 0;
}

function describe(err: unknown): string {
  if (err instanceof EvalError) return `${err.code} ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

export function main(argv: readonly string[]): number {
  try {
    const run = parseArgs(argv);
    switch (run.command) {
      case "help":
        console.log(USAGE);
        return 0;
      case "evaluate":
        return evaluateCommand(run.src, run.out, run.params);
      case "changes":
        return changesCommand(run.src, run.out);
      case "validate":
        return validateCommand(run.paths);
      case "build":
        return buildCommand(run.src, run.out);
    }
  } catch (err) {
    console.error(err instanceof UsageError ? `${err.message}\n${USAGE}` : `error: ${describe(err)}`);
    return 1;
  }
}
