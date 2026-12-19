// Exits 1 on an import between the top modules of src/ against their order, on a file of changes that loads
// the evaluator, and on a cycle of value imports between files of src/; exits 2 on a file it cannot place or
// read, and when it reads no file or no import between modules.
import { readFileSync } from "node:fs";
import { blankCommentsAndLiterals, forms, gitFiles, resolveImport, type TypeMark, Unsupported } from "./lib/imports.ts";

const ROOT_FILE = "src/core/index.ts";
// A file may import a file of its own top module or of a lower rank, not one of another module of its rank.
const CORE_RANKS: ReadonlyMap<string, number> = new Map([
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
const CLI_RANK = 9;
const OUTSIDE_THE_ORDER = "package.json";
const CHANGES = "src/core/changes/";
const EVALUATOR = new Set(["index.ts", "walk.ts", "rules.ts", "components.ts"].map((f) => `src/core/evaluate/${f}`));

interface Edge {
  from: string;
  to: string;
  type: TypeMark;
}

interface Place {
  module: string;
  rank: number;
}

function place(file: string): Place | string {
  if (file === ROOT_FILE) return { module: "index", rank: ROOT_RANK };
  if (file.startsWith("src/cli/")) return { module: "cli", rank: CLI_RANK };
  const parts = file.split("/");
  if (parts[1] !== "core" || parts.length < 4) return "not in a top module of src/";
  const rank = CORE_RANKS.get(parts[2]!);
  return rank === undefined ? `the top module ${parts[2]} has no rank` : { module: parts[2]!, rank };
}

const loads = ({ type }: Edge) => type !== "statement";

function valueImports(edges: readonly Edge[]): Map<string, string[]> {
  const next = new Map<string, string[]>();
  for (const e of edges.filter(loads)) next.set(e.from, [...new Set([...(next.get(e.from) ?? []), e.to])].sort());
  return next;
}

function cycles(next: ReadonlyMap<string, readonly string[]>): string[] {
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const found = new Set<string>();
  const visit = (file: string) => {
    state.set(file, "open");
    path.push(file);
    for (const to of next.get(file) ?? []) {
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

function evaluatorLoads(next: ReadonlyMap<string, readonly string[]>): string[] {
  const found: string[] = [];
  for (const start of [...next.keys()].filter((f) => f.startsWith(CHANGES)).sort()) {
    const via = new Map<string, string>([[start, start]]);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      const file = queue[i]!;
      for (const to of next.get(file) ?? []) {
        if (via.has(to)) continue;
        via.set(to, file);
        queue.push(to);
        if (!EVALUATOR.has(to)) continue;
        const chain = [to];
        while (chain[0] !== start) chain.unshift(via.get(chain[0]!)!);
        found.push(`${chain.join(" -> ")} (changes may not load the evaluator)`);
      }
    }
  }
  return found;
}

function main(): number {
  const listed = new Set(gitFiles());
  const files = gitFiles("src").filter((f) => /\.(ts|mjs)$/.test(f));
  const errors: string[] = [];
  const places = new Map<string, Place>();
  for (const file of listed) {
    if (!file.startsWith("src/") || !/\.(ts|mjs|json)$/.test(file)) continue;
    const p = place(file);
    if (typeof p === "string") errors.push(`${file}: ${p}`);
    else places.set(file, p);
  }

  const edges: Edge[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    try {
      for (const form of forms(text, blankCommentsAndLiterals(text), true)) {
        if (form.kind !== "import" && form.kind !== "reexport") continue;
        const to = resolveImport(listed, file, form.spec);
        if (to !== undefined) edges.push({ from: file, to, type: form.type });
      }
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      errors.push(`${file}: ${err.message}`);
    }
  }

  const findings: string[] = [];
  let between = 0;
  for (const { from, to } of edges) {
    const a = places.get(from);
    const b = places.get(to);
    if (a === undefined || to === OUTSIDE_THE_ORDER) continue;
    if (b === undefined) {
      if (!to.startsWith("src/")) errors.push(`${from}: imports ${to}, which is outside src/`);
      continue;
    }
    if (a.module === b.module) continue;
    between++;
    if (b.rank >= a.rank) findings.push(`${from} -> ${to} (${a.module} ${a.rank} imports ${b.module} ${b.rank})`);
  }
  if (files.length === 0) errors.push("no tracked .ts or .mjs file under src/");
  else if (between === 0 && errors.length === 0) errors.push("no import between top modules");
  if (errors.length > 0) {
    for (const e of errors) console.error(e);
    return 2;
  }
  const next = valueImports(edges);
  findings.push(...evaluatorLoads(next), ...cycles(next));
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
