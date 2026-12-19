import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules/.bin/tsx");
const SCRIPT = join(ROOT, "scripts/check-layers.ts");

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

type Tree = Record<string, string[]>;

function check(tree: Tree) {
  dir = mkdtempSync(join(tmpdir(), "madori-layers-"));
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.stderr}`);
  };
  git("init", "-q");
  for (const [path, lines] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${lines.join("\n")}\n`);
  }
  git("add", "-A");
  const r = spawnSync(TSX, [SCRIPT], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const CLEAN: Tree = {
  "package.json": ["{}"],
  "src/core/index.ts": [
    'import { evaluate } from "./evaluate/index.ts";',
    'import type { Data } from "./data/index.ts";',
    "export const run = (d: Data) => evaluate(d);",
  ],
  "src/core/data/index.ts": [
    'import { one } from "../num/rational.ts";',
    "export type Data = number;",
    "export const unit = one;",
  ],
  "src/core/num/rational.ts": [
    'import model from "../generated/model.json" with { type: "json" };',
    "export const one = model.one;",
  ],
  "src/core/generated/model.json": ['{ "one": 1 }'],
  "src/core/evaluate/index.ts": [
    'import pkg from "../../../package.json" with { type: "json" };',
    'import { parse } from "yaml";',
    'import { unit } from "../data/index.ts";',
    'export { walk } from "./walk.ts";',
    "export const evaluate = (d: number) => d + unit + parse(pkg.name);",
  ],
  "src/core/evaluate/walk.ts": ["export type Walk = number;", "export const walk = (x: Walk) => x;"],
  "src/core/changes/index.ts": ['import { walk } from "../evaluate/walk.ts";', "export const change = walk;"],
  "src/cli/main.ts": ['import { run } from "../core/index.ts";', "run(1);"],
};

describe("check-layers", { timeout: 30_000 }, () => {
  it("passes a tree in order and prints the files and imports it checked (S5)", () => {
    expect(check(CLEAN)).toEqual({
      status: 0,
      stdout: "7 files and 9 imports checked, none against the order and no cycle\n",
      stderr: "",
    });
  });

  it("names a value import of a higher-ranked module (S1, S5)", () => {
    const r = check({
      ...CLEAN,
      "src/core/data/index.ts": [
        'import { walk } from "../evaluate/walk.ts";',
        "export type Data = number;",
        "export const unit = walk(1);",
      ],
    });
    expect(r).toEqual({
      status: 1,
      stdout: "src/core/data/index.ts -> src/core/evaluate/walk.ts (data 3 imports evaluate 6)\n",
      stderr: "",
    });
  });

  it("names an upward type-only import and an upward re-export (S1)", () => {
    const r = check({
      ...CLEAN,
      "src/core/num/rational.ts": ['import type { Data } from "../data/index.ts";', "export const one: Data = 1;"],
      "src/core/data/index.ts": [
        'export type { Walk } from "../evaluate/walk.ts";',
        "export type Data = number;",
        "export const unit = 1;",
      ],
    });
    expect(r).toEqual({
      status: 1,
      stdout:
        "src/core/data/index.ts -> src/core/evaluate/walk.ts (data 3 imports evaluate 6)\n" +
        "src/core/num/rational.ts -> src/core/data/index.ts (num 0 imports data 3)\n",
      stderr: "",
    });
  });

  it("names a file of changes that imports the evaluator's entry (S4)", () => {
    const r = check({
      ...CLEAN,
      "src/core/changes/index.ts": ['import { evaluate } from "../evaluate/index.ts";', "export const change = evaluate;"],
    });
    expect(r).toEqual({
      status: 1,
      stdout: "src/core/changes/index.ts -> src/core/evaluate/index.ts (only src/core/index.ts may import it)\n",
      stderr: "",
    });
  });

  it("names a cycle of value imports between three files once (S2, S5)", () => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import { c } from "./c.ts";', "export const b = () => c;"],
      "src/core/evaluate/c.ts": ['export { a as c } from "./a.ts";'],
    });
    expect(r).toEqual({
      status: 1,
      stdout:
        "cycle: src/core/evaluate/a.ts -> src/core/evaluate/b.ts -> src/core/evaluate/c.ts -> src/core/evaluate/a.ts\n",
      stderr: "",
    });
  });

  it("names a cycle outside src/core too (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/cli/main.ts": ['import { run } from "../core/index.ts";', 'import { y } from "./yaml.ts";', "run(y);"],
      "src/cli/yaml.ts": ['import "./main.ts";', "export const y = 1;"],
    });
    expect(r).toEqual({
      status: 1,
      stdout: "cycle: src/cli/main.ts -> src/cli/yaml.ts -> src/cli/main.ts\n",
      stderr: "",
    });
  });

  it("passes a cycle that a type-only import closes (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import type { a } from "./a.ts";', "export const b = (x: typeof a) => x;"],
    });
    expect(r).toEqual({
      status: 0,
      stdout: "9 files and 11 imports checked, none against the order and no cycle\n",
      stderr: "",
    });
  });

  it("counts an import of names all marked type as a value import, which verbatimModuleSyntax keeps (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import { type a } from "./a.ts";', "export const b = (x: typeof a) => x;"],
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("cycle: src/core/evaluate/a.ts -> src/core/evaluate/b.ts -> src/core/evaluate/a.ts\n");
  });

  it.each([
    [
      "a top module with no rank",
      { "src/core/render/index.ts": ["export const r = 1;"] },
      "src/core/render/index.ts: the top module render has no rank",
    ],
    [
      "a file directly under src/core",
      { "src/core/extra.ts": ["export const e = 1;"] },
      "src/core/extra.ts: not in a top module of src/core",
    ],
    [
      "an import from src/core of a file outside it",
      { "src/core/changes/index.ts": ['import { run } from "../../cli/main.ts";', "export const change = run;"] },
      "src/core/changes/index.ts: imports src/cli/main.ts, which is outside src/core",
    ],
    [
      "a form the shared reader does not know",
      { "src/core/num/rational.ts": ['export * from "../generated/model.json";'] },
      "src/core/num/rational.ts: cannot read: export * from",
    ],
    [
      "an import that names no listed file",
      { "src/core/num/rational.ts": ['import { x } from "./missing.ts";', "export const one = x;"] },
      "src/core/num/rational.ts: cannot resolve: ./missing.ts",
    ],
  ])("exits 2 on %s (S6)", (_, extra, message) => {
    const r = check({ ...CLEAN, ...extra });
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain(message);
  });

  it("exits 2 when no file is under src/core (S6)", () => {
    expect(check({ "src/cli/main.ts": ["export const m = 1;"] })).toEqual({
      status: 2,
      stdout: "",
      stderr: "no tracked .ts, .mjs, or .json file under src/core\n",
    });
  });
});
