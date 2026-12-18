import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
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

const readFile: ReadFile = (path) => {
  try {
    return readFileSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
};

// `<dir>/<name>.<ext>` -> `<name>` without `strip`, as Python's `Path.stem.replace(strip, "")`.
function stem(path: string, strip: string): string {
  const name = basename(path);
  return name.slice(0, name.length - extname(name).length).replaceAll(strip, "");
}

function writeYaml(path: string, header: string, data: unknown, flow: Flow): void {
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
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  console.log(`-> ${path}`);
}

function readDocument(path: string): DataMap {
  const doc = sourceToData(parseSource(readSource(readFile, path, "EVL-09", [], "the document"), []), []);
  if (!isDataMap(doc)) throw new EvalError("SCH-01", [], `${path} is not a YAML mapping`);
  return doc;
}

function reportEvalError(r: EvalResult & { ok: false }): number {
  console.error(`evaluation error: ${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return 1;
}

function evaluateCommand(args: string[]): number {
  const params: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--param") {
      rest.push(args[i]!);
      continue;
    }
    const pair = args[++i];
    const eq = pair?.indexOf("=") ?? -1;
    if (pair === undefined || eq < 1) throw new UsageError("--param needs name=value");
    params[pair.slice(0, eq)] = pair.slice(eq + 1);
  }

  if (rest[0] === "--changes") {
    const [, src, out, ...extra] = rest;
    if (src === undefined || extra.length > 0) throw new UsageError("evaluate --changes takes <changes> [out]");
    if (Object.keys(params).length > 0) throw new UsageError("--param does not apply to --changes");
    const r = applyChanges(src, { readFile });
    if (!r.ok) return reportEvalError(r);
    const dst = out ?? join(dirname(src), "build", `${stem(src, ".changes")}.resolved.yaml`);
    writeYaml(dst, `Resolved document from applying ${basename(src)}, written by the evaluator.`, r.doc, "numbers-up-to-4");
    return 0;
  }

  const [src, out, ...extra] = rest;
  if (src === undefined || extra.length > 0) throw new UsageError("evaluate takes <src> [out]");
  const r = evaluate(src, { readFile, params });
  if (!r.ok) return reportEvalError(r);
  const dst = out ?? join(dirname(src), "build", `${stem(src, ".src")}.resolved.yaml`);
  writeYaml(dst, `Resolved document of ${basename(src)}, written by the evaluator.`, r.doc, "numbers-up-to-4");
  return 0;
}

const count = (items: Issue[], severity: Issue["severity"]) => items.filter((i) => i.severity === severity).length;

function validateCommand(paths: string[]): number {
  if (paths.length === 0) throw new UsageError("validate takes <doc> [<doc> ...]");
  let failed = 0;
  for (const path of paths) {
    let items: Issue[];
    try {
      items = validate(readDocument(path)).items;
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

function buildCommand(args: string[]): number {
  const [src, out, ...extra] = args;
  if (src === undefined || extra.length > 0) throw new UsageError("build takes <doc> [out]");
  const r = build(readDocument(src), { source: basename(src) });
  if (!r.ok) {
    console.error(`${src}: cannot build a document with validation errors (see madori validate)`);
    for (const i of r.items) console.error(`  ${i.severity} ${i.code} ${i.message}`);
    return 1;
  }
  const dir = basename(dirname(src)) === "build" ? dirname(src) : join(dirname(src), "build");
  const dst = out ?? join(dir, `${stem(src, ".resolved")}.build.yaml`);
  writeYaml(dst, `Build output of ${basename(src)}, written by the builder.`, r.result, "scalars-up-to-12");
  return 0;
}

function describe(err: unknown): string {
  if (err instanceof EvalError) return `${err.code} ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}

export function main(argv: readonly string[]): number {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "evaluate":
        return evaluateCommand(args);
      case "validate":
        return validateCommand(args);
      case "build":
        return buildCommand(args);
      case "--help":
      case "-h":
        console.log(USAGE);
        return 0;
      default:
        throw new UsageError(command === undefined ? "no command given" : `unknown command ${command}`);
    }
  } catch (err) {
    console.error(err instanceof UsageError ? `${err.message}\n${USAGE}` : `error: ${describe(err)}`);
    return 1;
  }
}
