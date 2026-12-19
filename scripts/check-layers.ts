// Exits 1 on an import of src/core against the order of its top modules, and on a cycle of value imports
// between files of src/; exits 2 on a file it cannot place or read.
import { readFileSync } from "node:fs";
import { blankCommentsAndLiterals, forms, gitFiles, resolveImport, Unsupported } from "./lib/imports.ts";

const CORE = "src/core/";
const ROOT_FILE = "src/core/index.ts";
// A file may import a file of its own top module or of a lower rank.
const RANKS: ReadonlyMap<string, number> = new Map([
  ["generated", 0],
  ["num", 0],
  ["expr", 1],
  ["geom", 2],
  ["data", 3],
  ["validate", 4],
  ["build", 5],
  ["evaluate", 6],
  ["changes", 7],
]);
const ROOT_RANK = 8;
const OUTSIDE_THE_ORDER = new Set(["package.json"]);
// Loading the evaluator's entry loads all of it.
const ROOT_ONLY = new Set(["src/core/evaluate/index.ts"]);

interface Edge {
  from: string;
  to: string;
  typeOnly: boolean;
}

interface Place {
  module: string;
  rank: number;
}

function place(file: string): Place | string {
  if (file === ROOT_FILE) return { module: "index", rank: ROOT_RANK };
  const parts = file.split("/");
  if (parts.length < 4) return "not in a top module of src/core";
  const rank = RANKS.get(parts[2]!);
  return rank === undefined ? `the top module ${parts[2]} has no rank` : { module: parts[2]!, rank };
}

function cycles(edges: readonly Edge[]): string[] {
  const next = new Map<string, string[]>();
  for (const { from, to, typeOnly } of edges) if (!typeOnly) next.set(from, [...(next.get(from) ?? []), to]);
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const found = new Set<string>();
  const visit = (file: string) => {
    state.set(file, "open");
    path.push(file);
    for (const to of [...new Set(next.get(file) ?? [])].sort()) {
      if (state.get(to) === "open") {
        const loop = path.slice(path.indexOf(to));
        const start = loop.indexOf([...loop].sort()[0]!);
        const rotated = [...loop.slice(start), ...loop.slice(0, start)];
        found.add(`cycle: ${[...rotated, rotated[0]].join(" -> ")}`);
      } else if (!state.has(to)) {
        visit(to);
      }
    }
    path.pop();
    state.set(file, "done");
  };
  for (const file of [...next.keys()].sort()) if (!state.has(file)) visit(file);
  return [...found].sort();
}

function main(): number {
  const listed = new Set(gitFiles());
  const files = gitFiles("src").filter((f) => /\.(ts|mjs)$/.test(f));
  const errors: string[] = [];
  const places = new Map<string, Place>();
  for (const file of listed) {
    if (!file.startsWith(CORE) || !/\.(ts|mjs|json)$/.test(file)) continue;
    const p = place(file);
    if (typeof p === "string") errors.push(`${file}: ${p}`);
    else places.set(file, p);
  }
  if (places.size === 0 && errors.length === 0) errors.push("no tracked .ts, .mjs, or .json file under src/core");

  const edges: Edge[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    try {
      for (const form of forms(text, blankCommentsAndLiterals(text), true)) {
        if (form.kind !== "import" && form.kind !== "reexport") continue;
        const to = resolveImport(listed, file, form.spec);
        if (to !== undefined) edges.push({ from: file, to, typeOnly: form.typeOnly });
      }
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      errors.push(`${file}: ${err.message}`);
    }
  }

  const findings: string[] = [];
  for (const { from, to } of edges) {
    const a = places.get(from);
    const b = places.get(to);
    if (a === undefined || OUTSIDE_THE_ORDER.has(to)) continue;
    if (b === undefined) {
      if (!to.startsWith(CORE)) errors.push(`${from}: imports ${to}, which is outside src/core`);
    } else if (ROOT_ONLY.has(to) && from !== ROOT_FILE) {
      findings.push(`${from} -> ${to} (only ${ROOT_FILE} may import it)`);
    } else if (b.rank > a.rank) {
      findings.push(`${from} -> ${to} (${a.module} ${a.rank} imports ${b.module} ${b.rank})`);
    }
  }
  if (errors.length > 0) {
    for (const e of errors) console.error(e);
    return 2;
  }
  findings.push(...cycles(edges));
  if (findings.length > 0) {
    for (const f of findings) console.log(f);
    return 1;
  }
  console.log(`${files.length} files and ${edges.length} imports checked, none against the order and no cycle`);
  return 0;
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 2;
}
