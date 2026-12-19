import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "scripts/check-layers.ts");

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

type Tree = Record<string, string[]>;

// `links` maps the path of a symbolic link to its target, relative to the link.
function check(tree: Tree, links: Record<string, string> = {}) {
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
  for (const [path, target] of Object.entries(links)) symlinkSync(target, join(dir, path));
  git("add", "-A");
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const passed = (files: number, imports: number) => ({
  status: 0,
  stdout: `${files} files and ${imports} imports checked, none against the order and no cycle\n`,
  stderr: "",
});
const failed = (...lines: string[]) => ({ status: 1, stdout: lines.map((l) => `${l}\n`).join(""), stderr: "" });

const CLEAN: Tree = {
  "package.json": ["{}"],
  "src/core/index.ts": [
    'import { evaluate } from "./evaluate/index.ts";',
    'import type { Data } from "./data/index.ts";',
    "export const run = (d: Data) => evaluate(d);",
  ],
  "src/core/data/index.ts": [
    'import model from "../generated/model.json" with { type: "json" };',
    'import { one } from "../num/rational.ts";',
    "export type Data = number;",
    "export const unit = one + model.one;",
  ],
  "src/core/num/rational.ts": ["export const one = 1;"],
  "src/core/generated/model.json": ['{ "one": 1 }'],
  "src/core/evaluate/index.ts": [
    'import pkg from "../../../package.json" with { type: "json" };',
    'import { parse } from "yaml";',
    'import { unit } from "../data/index.ts";',
    'export { load } from "./load.ts";',
    "export const evaluate = (d: number) => d + unit + parse(pkg.name);",
  ],
  "src/core/evaluate/load.ts": ["export type Loaded = number;", "export const load = (x: Loaded) => x;"],
  "src/core/evaluate/walk.ts": ['import { load } from "./load.ts";', "export const walk = load;"],
  "src/core/changes/index.ts": ['import { load } from "../evaluate/load.ts";', "export const change = load;"],
  "src/cli/main.ts": ['import { run } from "../core/index.ts";', "run(1);"],
};

const LOADS_EVALUATOR = "(changes may not load the evaluator)";

describe("check-layers", { timeout: 30_000 }, () => {
  it("passes a tree in order and prints the files and imports it checked (S5)", () => {
    expect(check(CLEAN)).toEqual(passed(8, 10));
  });

  it("names a value import of a higher-ranked module (S1, S5)", () => {
    const r = check({
      ...CLEAN,
      "src/core/num/rational.ts": ['import { load } from "../evaluate/load.ts";', "export const one = load(1);"],
    });
    expect(r).toEqual(failed("src/core/num/rational.ts -> src/core/evaluate/load.ts (num 0 imports evaluate 6)"));
  });

  it("names an upward type-only import and an upward type-only re-export (S1)", () => {
    const r = check({
      ...CLEAN,
      "src/core/num/rational.ts": ['import type { Data } from "../data/index.ts";', "export const one: Data = 1;"],
      "src/core/data/index.ts": [
        'export type { Loaded } from "../evaluate/load.ts";',
        "export type Data = number;",
        "export const unit = 1;",
      ],
    });
    expect(r).toEqual(
      failed(
        "src/core/data/index.ts -> src/core/evaluate/load.ts (data 3 imports evaluate 6)",
        "src/core/num/rational.ts -> src/core/data/index.ts (num 0 imports data 3)",
      ),
    );
  });

  it("names an import between two modules of the same rank (S1)", () => {
    const r = check({
      ...CLEAN,
      "src/core/num/rational.ts": [
        'import model from "../generated/model.json" with { type: "json" };',
        "export const one = model.one;",
      ],
    });
    expect(r).toEqual(failed("src/core/num/rational.ts -> src/core/generated/model.json (num 0 imports generated 0)"));
  });

  it("names an import of src/cli from src/core (S1)", () => {
    const r = check({
      ...CLEAN,
      "src/cli/yaml.ts": ["export const y = 1;"],
      "src/core/num/rational.ts": ['import { y } from "../../cli/yaml.ts";', "export const one = y;"],
    });
    expect(r).toEqual(failed("src/core/num/rational.ts -> src/cli/yaml.ts (num 0 imports cli 9)"));
  });

  it("passes src/cli importing a file inside a module of the core (S1)", () => {
    const r = check({
      ...CLEAN,
      "src/cli/main.ts": [
        'import { run } from "../core/index.ts";',
        'import { load } from "../core/evaluate/load.ts";',
        "run(load(1));",
      ],
    });
    expect(r).toEqual(passed(8, 11));
  });

  it.each(["index.ts", "walk.ts", "rules.ts", "components.ts"])("names a file of changes that imports evaluate/%s (S4)", (file) => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/rules.ts": ["export const rules = 1;"],
      "src/core/evaluate/components.ts": ["export const components = 1;"],
      "src/core/changes/index.ts": [`import "../evaluate/${file}";`],
    });
    expect(r).toEqual(failed(`src/core/changes/index.ts -> src/core/evaluate/${file} ${LOADS_EVALUATOR}`));
  });

  it.each([
    [
      "through a path with ./ in it",
      { "src/core/changes/index.ts": ['import { evaluate } from "../evaluate/./index.ts";'] },
      ["src/core/changes/index.ts -> src/core/evaluate/index.ts"],
    ],
    [
      "through a file of evaluate that loads it",
      {
        "src/core/changes/index.ts": ['import { relay } from "../evaluate/relay.ts";'],
        "src/core/evaluate/relay.ts": ['import { walk } from "./walk.ts";', "export const relay = walk;"],
      },
      ["src/core/changes/index.ts -> src/core/evaluate/relay.ts -> src/core/evaluate/walk.ts"],
    ],
  ])("names a file of changes that loads the evaluator %s (S4)", (_, extra, chains) => {
    expect(check({ ...CLEAN, ...extra })).toEqual(failed(...chains.map((c) => `${c} ${LOADS_EVALUATOR}`)));
  });

  it.each([".mts", ".cts", ".tsx", ".js", ".cjs"])("reads a %s file of changes that relays the evaluator (S4, S12)", (ext) => {
    const r = check({
      ...CLEAN,
      "src/core/changes/index.ts": [`import { relay } from "./relay${ext}";`, "export const change = relay;"],
      [`src/core/changes/relay${ext}`]: ['import { walk } from "../evaluate/walk.ts";', "export const relay = walk;"],
    });
    expect(r).toEqual(
      failed(
        `src/core/changes/index.ts -> src/core/changes/relay${ext} -> src/core/evaluate/walk.ts ${LOADS_EVALUATOR}`,
        `src/core/changes/relay${ext} -> src/core/evaluate/walk.ts ${LOADS_EVALUATOR}`,
      ),
    );
  });

  it("names every file of changes that loads the evaluator and every cycle (S5)", () => {
    const r = check({
      ...CLEAN,
      "src/core/changes/index.ts": ['import { walk } from "../evaluate/walk.ts";', "export const change = walk;"],
      "src/core/changes/other.ts": ['import { evaluate } from "../evaluate/index.ts";', "export const other = evaluate;"],
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import { a } from "./a.ts";', "export const b = () => a;"],
      "src/cli/x.ts": ['import { y } from "./y.ts";', "export const x = () => y;"],
      "src/cli/y.ts": ['import { x } from "./x.ts";', "export const y = () => x;"],
    });
    expect(r).toEqual(
      failed(
        `src/core/changes/index.ts -> src/core/evaluate/walk.ts ${LOADS_EVALUATOR}`,
        `src/core/changes/other.ts -> src/core/evaluate/index.ts ${LOADS_EVALUATOR}`,
        "cycle: src/cli/x.ts -> src/cli/y.ts -> src/cli/x.ts",
        "cycle: src/core/evaluate/a.ts -> src/core/evaluate/b.ts -> src/core/evaluate/a.ts",
      ),
    );
  });

  it("passes a file of changes that imports only types of the evaluator (S4)", () => {
    const r = check({
      ...CLEAN,
      "src/core/changes/index.ts": [
        'import type { evaluate } from "../evaluate/index.ts";',
        "export type Change = typeof evaluate;",
      ],
    });
    expect(r).toEqual(passed(8, 10));
  });

  it("names a cycle of value imports between three files once, a re-export closing it (S2, S5)", () => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import { c } from "./c.ts";', "export const b = () => c;"],
      "src/core/evaluate/c.ts": ['export { a as c } from "./a.ts";'],
    });
    expect(r).toEqual(
      failed("cycle: src/core/evaluate/a.ts -> src/core/evaluate/b.ts -> src/core/evaluate/c.ts -> src/core/evaluate/a.ts"),
    );
  });

  it("names a cycle closed by a side-effect import, outside src/core (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/cli/main.ts": ['import { run } from "../core/index.ts";', 'import { y } from "./yaml.ts";', "run(y);"],
      "src/cli/yaml.ts": ['import "./main.ts";', "export const y = 1;"],
    });
    expect(r).toEqual(failed("cycle: src/cli/main.ts -> src/cli/yaml.ts -> src/cli/main.ts"));
  });

  it("reads .mjs files and names a cycle closed by a destructured await import (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/cli/madori.mjs": ['const { main } = await import("./main.ts");', "main();"],
      "src/cli/main.ts": ['import "./madori.mjs";', 'import { run } from "../core/index.ts";', "export const main = () => run(1);"],
    });
    expect(r).toEqual(failed("cycle: src/cli/madori.mjs -> src/cli/main.ts -> src/cli/madori.mjs"));
  });

  it("passes a cycle that an import type statement closes (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import type { a } from "./a.ts";', "export const b = (x: typeof a) => x;"],
    });
    expect(r).toEqual(passed(10, 12));
  });

  it("counts an import of names all marked type as a value import, which verbatimModuleSyntax keeps (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export const a = () => b;"],
      "src/core/evaluate/b.ts": ['import { type a } from "./a.ts";', "export const b = (x: typeof a) => x;"],
    });
    expect(r).toEqual(failed("cycle: src/core/evaluate/a.ts -> src/core/evaluate/b.ts -> src/core/evaluate/a.ts"));
  });

  it("counts a re-export of names all marked type in a cycle, and not an export type statement (S11)", () => {
    const tree = (reexport: string) => ({
      ...CLEAN,
      "src/core/evaluate/a.ts": ['import { b } from "./b.ts";', "export type A = number;", "export const a = () => b;"],
      "src/core/evaluate/b.ts": [reexport, "export const b = 1;"],
    });
    expect(check(tree('export { type A } from "./a.ts";'))).toEqual(
      failed("cycle: src/core/evaluate/a.ts -> src/core/evaluate/b.ts -> src/core/evaluate/a.ts"),
    );
    expect(check(tree('export type { A } from "./a.ts";'))).toEqual(passed(10, 12));
  });

  it.each([
    ["if", "if (s)"],
    ["while", "while (s)"],
    ["for", "for (const c of s)"],
  ])("reads / after the condition of %s as a regular expression (S13)", (_, head) => {
    const r = check({
      ...CLEAN,
      "src/core/num/rational.ts": [
        'const s = "x";',
        `${head} /\`/.test(s);`,
        'import { load } from "../evaluate/load.ts";',
        "export const one = load(1);",
      ],
    });
    expect(r).toEqual(failed("src/core/num/rational.ts -> src/core/evaluate/load.ts (num 0 imports evaluate 6)"));
  });

  it("reads / after other parentheses as a division (S13)", () => {
    const r = check({
      ...CLEAN,
      "src/core/num/rational.ts": [
        "const n = 4;",
        "const half = (n) / 2, t = `/`;",
        'import { load } from "../evaluate/load.ts";',
        "export const one = load(half) + t.length;",
      ],
    });
    expect(r).toEqual(failed("src/core/num/rational.ts -> src/core/evaluate/load.ts (num 0 imports evaluate 6)"));
  });

  it("exits 2 on a symbolic link under src/ (S14)", () => {
    const r = check(
      { ...CLEAN, "src/core/evaluate/walk.ts": ["export const walk = 1;"], "src/core/changes/index.ts": ['import "./walk.ts";'] },
      { "src/core/changes/walk.ts": "../evaluate/walk.ts" },
    );
    expect(r).toEqual({ status: 2, stdout: "", stderr: "src/core/changes/walk.ts: a symbolic link\n" });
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
      "src/core/extra.ts: not in a top module of src/",
    ],
    [
      "a directory of src/ with no rank",
      { "src/web/app.ts": ["export const w = 1;"] },
      "src/web/app.ts: not in a top module of src/",
    ],
    [
      "an import from src/ of a file outside it",
      {
        "scripts/x.ts": ["export const x = 1;"],
        "src/core/changes/index.ts": ['import { x } from "../../../scripts/x.ts";', "export const change = x;"],
      },
      "src/core/changes/index.ts: imports scripts/x.ts, which is outside src/",
    ],
    [
      "a form the shared reader does not know",
      { "src/core/num/rational.ts": ['export * from "./other.ts";'] },
      "src/core/num/rational.ts: cannot read: export * from",
    ],
    [
      "an import that names no listed file",
      { "src/core/num/rational.ts": ['import { x } from "./missing.ts";', "export const one = x;"] },
      "src/core/num/rational.ts: cannot resolve: ./missing.ts",
    ],
    [
      "a file of src/ that has no place, of an extension it does not read",
      {
        "src/core/stray.txt": ["walk"],
        "src/core/changes/index.ts": ['import "../stray.txt";'],
      },
      "src/core/stray.txt: not in a top module of src/\nsrc/core/changes/index.ts: imports src/core/stray.txt, which has no place in the order",
    ],
    [
      "an absolute specifier",
      { "src/core/changes/index.ts": ['import { walk } from "/src/core/evaluate/walk.ts";'] },
      "src/core/changes/index.ts: an absolute specifier: /src/core/evaluate/walk.ts",
    ],
    [
      "a file: specifier",
      { "src/core/changes/index.ts": ['const { walk } = await import("file:///src/core/evaluate/walk.ts");'] },
      "src/core/changes/index.ts: an absolute specifier: file:///src/core/evaluate/walk.ts",
    ],
    [
      "a template literal still open at the end of a file",
      { "src/core/num/rational.ts": ["export const one = 1;", "const t = `", 'import { load } from "../evaluate/load.ts";'] },
      "src/core/num/rational.ts: a template literal opened on line 2 is still open at the end of the file",
    ],
    [
      "a substitution still open at the end of a file",
      { "src/core/num/rational.ts": ["export const one = 1;", "const t = `${one", 'import { load } from "../evaluate/load.ts";'] },
      "src/core/num/rational.ts: a template literal opened on line 2 is still open at the end of the file",
    ],
    [
      "a block comment still open at the end of a file",
      { "src/core/num/rational.ts": ["export const one = 1;", "/*", 'import { load } from "../evaluate/load.ts";'] },
      "src/core/num/rational.ts: a block comment opened on line 2 is still open at the end of the file",
    ],
    [
      "an import( of a template literal",
      { "src/cli/madori.mjs": ["const { main } = await import(`./main.ts`);"] },
      "src/cli/madori.mjs: import( of a computed specifier: import(`./main.ts`);",
    ],
    [
      "an import( of a variable",
      { "src/cli/madori.mjs": ['const path = "./main.ts";', "const { main } = await import(path);"] },
      "src/cli/madori.mjs: import( of a computed specifier: import(path);",
    ],
  ])("exits 2 on %s (S6, S12-S14)", (_, extra, message) => {
    const r = check({ ...CLEAN, ...extra });
    expect(r).toEqual({ status: 2, stdout: "", stderr: expect.stringContaining(message) });
  });

  it("exits 2 when it reads no file under src/ (S6)", () => {
    expect(check({ "package.json": ["{}"] })).toEqual({
      status: 2,
      stdout: "",
      stderr: "no tracked .ts, .mts, .cts, .tsx, .js, .mjs, .cjs file under src/\n",
    });
  });

  it.each([
    ["no import", { "src/core/num/rational.ts": ["export const one = 1;"] }],
    [
      "imports inside one module only",
      {
        "src/core/num/rational.ts": ['import { two } from "./two.ts";', "export const one = two - 1;"],
        "src/core/num/two.ts": ["export const two = 2;"],
      },
    ],
  ])("exits 2 when no import crosses a top module: %s (S6, S10)", (_, tree) => {
    expect(check(tree)).toEqual({ status: 2, stdout: "", stderr: "no import between top modules\n" });
  });
});
