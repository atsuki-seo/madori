import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const TSX = join(ROOT, "node_modules/.bin/tsx");
const SCRIPT = join(ROOT, "scripts/check-exports.ts");

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

type Tree = Record<string, string[]>;

// `links` maps the path of an untracked symbolic link to its target, relative to the link.
function check(tree: Tree, untracked: Tree = {}, links: Record<string, string> = {}) {
  dir = mkdtempSync(join(tmpdir(), "madori-exports-"));
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.stderr}`);
  };
  const write = (files: Tree) => {
    for (const [path, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(dir!, path)), { recursive: true });
      writeFileSync(join(dir!, path), `${lines.join("\n")}\n`);
    }
  };
  git("init", "-q");
  write(tree);
  git("add", "-A");
  write(untracked);
  for (const [path, target] of Object.entries(links)) symlinkSync(target, join(dir, path));
  const r = spawnSync(TSX, [SCRIPT], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const CLEAN: Tree = {
  "src/core/index.ts": ["export { b } from \"../b.ts\";"],
  "src/a.ts": ["export function used(): number {", "  return 1;", "}"],
  "src/b.ts": ["import { used } from \"./a.ts\";", "export const b = used();"],
};

describe("check-exports", { timeout: 30_000 }, () => {
  it("passes a clean tree and prints the number of exports checked (S3)", () => {
    expect(check(CLEAN)).toEqual({ status: 0, stdout: "3 exports checked, none needless or dead\n", stderr: "" });
  });

  it("names an export nobody imports (S1)", () => {
    const r = check({ ...CLEAN, "src/c.ts": ["export function lonely(): void {}", "export type Alone = number;"] });
    expect(r).toEqual({ status: 1, stdout: "needless src/c.ts Alone\nneedless src/c.ts lonely\norphan src/c.ts\n", stderr: "" });
  });

  it("names a value only a test imports and its own file does not use (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/d.ts": ["export function testOnly(): number {", "  return 2;", "}"],
      "test/d.test.ts": ["import { testOnly } from \"../src/d.ts\";", "testOnly();"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/d.ts testOnly\norphan src/d.ts\n", stderr: "" });
  });

  it("passes a value a test imports when its own file also calls it (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/core/index.ts": ["export { b } from \"../b.ts\";", "export { wrap } from \"../e.ts\";"],
      "src/e.ts": [
        "export function helper(): number {",
        "  return 3;",
        "}",
        "export function wrap(): number {",
        "  return helper() + 1;",
        "}",
      ],
      "test/e.test.ts": ["import { helper } from \"../src/e.ts\";", "helper();"],
    });
    expect(r).toEqual({ status: 0, stdout: "6 exports checked, none needless or dead\n", stderr: "" });
  });

  it.each([
    ["export *", { "src/c.ts": ["export * from \"./a.ts\";"] }, "src/c.ts: cannot read: export * from \"./a.ts\";"],
    ["export default under src/", { "src/c.ts": ["export default 1;"] }, "src/c.ts: export default"],
    [
      "an unresolvable relative specifier",
      { "test/x.test.ts": ["import { used } from \"../src/missing.ts\";"] },
      "test/x.test.ts: cannot resolve: ../src/missing.ts",
    ],
  ])("exits 2 on %s (S4)", (_, extra, message) => {
    expect(check({ ...CLEAN, ...extra })).toEqual({ status: 2, stdout: "", stderr: `${message}\n` });
  });

  it.each([
    // The reader blanks the file before check-exports.ts reads it file by file, so this message names no file.
    [
      "a template literal still open at the end of a file",
      { "src/c.ts": ["export const c = `", 'import { used } from "./a.ts";'] },
      "a template literal opened on line 1 is still open at the end of the file",
    ],
    [
      "an absolute specifier",
      { "test/x.test.ts": ['import { used } from "/src/a.ts";'] },
      "test/x.test.ts: an absolute specifier: /src/a.ts",
    ],
  ])("exits 2 on %s, as check-layers does", (_, extra, message) => {
    expect(check({ ...CLEAN, ...extra })).toEqual({ status: 2, stdout: "", stderr: `${message}\n` });
  });

  it("exits 2 on an untracked symbolic link under src/, as check-layers does", () => {
    const r = check(CLEAN, {}, { "src/c.ts": "./a.ts" });
    expect(r).toEqual({ status: 2, stdout: "", stderr: "src/c.ts: a symbolic link\n" });
  });

  it("allows export default outside src/ (S4)", () => {
    const r = check({ ...CLEAN, "scripts/adapter.ts": ["export default function adapter(): void {}"] });
    expect(r).toEqual({ status: 0, stdout: "3 exports checked, none needless or dead\n", stderr: "" });
  });

  it.each([
    ["an inline type import", "scripts/g.ts", ["import { type T } from \"../src/f.ts\";"]],
    ["an import type statement", "scripts/g.ts", ["import type { T } from \"../src/f.ts\";"]],
    ["a rename with as", "scripts/g.ts", ["import {", "  type T as Renamed,", "} from \"../src/f.ts\";"]],
    ["a re-export", "src/core/index.ts", ["export { b } from \"../b.ts\";", "export type { T } from \"../f.ts\";"]],
    ["a destructured await import", "src/cli/madori.mjs", ["const { T } = await import(\"../f.ts\");"]],
  ])("counts %s as an import (S5)", (_, path, lines) => {
    const r = check({ ...CLEAN, "src/f.ts": ["export type T = number;"], [path]: lines });
    const total = path === "src/core/index.ts" ? 5 : 4;
    const orphan = path.startsWith("scripts/") ? "orphan src/f.ts\n" : "";
    expect(r).toEqual({
      status: orphan === "" ? 0 : 1,
      stdout: orphan === "" ? `${total} exports checked, none needless or dead\n` : orphan,
      stderr: "",
    });
  });

  it.each([
    ["a namespace import", { "src/c.ts": ["import * as ns from \"./a.ts\";"] }, "src/c.ts: import * as ns"],
    [
      "an await import that is not destructured",
      { "src/c.mjs": ["const m = await import(\"./a.ts\");"] },
      "src/c.mjs: import(\"./a.ts\") without destructuring",
    ],
    [
      "an export list without from",
      { "src/c.ts": ["const local = 1;", "export { local };"] },
      "src/c.ts: export {…} without from: export { local }",
    ],
    [
      "an export declaration with two names",
      { "src/c.ts": ["export const one = 1, two = 2;"] },
      "src/c.ts: export declaration with more than one name: one",
    ],
    [
      "an export declaration with two names and no initializers",
      { "src/c.ts": ["export let x: number, y: number;"] },
      "src/c.ts: export declaration with more than one name: x",
    ],
    [
      "an export declaration with a second name on the next line",
      { "src/c.ts": ["export const p = 1,", "  q = 2;"] },
      "src/c.ts: export declaration with more than one name: p",
    ],
  ])("exits 2 on %s (S12)", (_, extra, message) => {
    expect(check({ ...CLEAN, ...extra })).toEqual({ status: 2, stdout: "", stderr: `${message}\n` });
  });

  it("reads one name from declarations whose commas sit in types, calls, literals, or regexes (S12)", () => {
    const r = check({
      ...CLEAN,
      "src/core/index.ts": [
        "export { b } from \"../b.ts\";",
        "export const m: Map<string, number> = new Map<string, number>();",
        "export const pair = <A, B>(a: A, b: B): [A, B] => [a, b];",
        "export const call = Math.max(1, 2);",
        "export const obj = { a: 1, b: 2 };",
        "export const text = \"x, y = 1\";",
        "export const re = /x, c = 1/;",
        "export const tpl = `${text}, z = ${call}`;",
      ],
      "scripts/load.ts": ["export async function load(url: string): Promise<unknown> {", "  return import(url);", "}"],
    });
    expect(r).toEqual({ status: 0, stdout: "10 exports checked, none needless or dead\n", stderr: "" });
  });

  it("names a re-export of src/ that nobody imports (S13)", () => {
    const r = check({ ...CLEAN, "src/x.ts": ["export type X = number;"], "src/y.ts": ["export type { X } from \"./x.ts\";"] });
    expect(r).toEqual({ status: 1, stdout: "needless src/y.ts X\norphan src/y.ts\n", stderr: "" });
  });

  it("names a value only a test imports through a re-export (S13)", () => {
    const r = check({
      ...CLEAN,
      "src/x.ts": ["export function f(): number {", "  return 1;", "}"],
      "src/y.ts": ["export { f } from \"./x.ts\";"],
      "test/y.test.ts": ["import { f } from \"../src/y.ts\";", "f();"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/x.ts f\norphan src/y.ts\n", stderr: "" });
  });

  it("counts an import only for the file it names (S14)", () => {
    const r = check({
      ...CLEAN,
      "src/k1.ts": ["export type Kind = 1;"],
      "src/k2.ts": ["export type Kind = 2;"],
      "src/use.ts": ["import type { Kind } from \"./k1.ts\";", "const k: Kind = 1;", "console.log(k);"],
    });
    expect(r).toEqual({ status: 1, stdout: "needless src/k2.ts Kind\norphan src/k2.ts\norphan src/use.ts\n", stderr: "" });
  });

  it.each([
    ["a line comment", "// testOnly stays for the tests."],
    ["a block comment", "/* testOnly stays for the tests. */"],
  ])("does not count a mention in %s of its own file as a use (S15)", (_, comment) => {
    const r = check({
      ...CLEAN,
      "src/d.ts": [comment, "export function testOnly(): number {", "  return 2;", "}"],
      "test/d.test.ts": ["import { testOnly } from \"../src/d.ts\";", "testOnly();"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/d.ts testOnly\norphan src/d.ts\n", stderr: "" });
  });

  it("reads an untracked file that is not ignored (S16)", () => {
    const r = check(CLEAN, { "src/u.ts": ["export const untracked = 1;"] });
    expect(r).toEqual({ status: 1, stdout: "needless src/u.ts untracked\norphan src/u.ts\n", stderr: "" });
  });

  it("exits 2 on a src/ file of another extension (S17)", () => {
    const r = check({ ...CLEAN, "src/x.js": ["export const x = 1;"] });
    expect(r).toEqual({ status: 2, stdout: "", stderr: "src/x.js: not a .ts, .mjs, .json, or .md file\n" });
  });

  it("allows .json and .md files under src/ (S17)", () => {
    const r = check({ ...CLEAN, "src/data.json": ["{}"], "src/core/generated/README.md": ["# Generated"] });
    expect(r).toEqual({ status: 0, stdout: "3 exports checked, none needless or dead\n", stderr: "" });
  });

  it("passes a value a test imports when another src/ file imports it too (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/core/index.ts": ["export { b } from \"../b.ts\";", "export { shared } from \"../d.ts\";"],
      "src/d.ts": ["export function shared(): number {", "  return 2;", "}"],
      "test/d.test.ts": ["import { shared } from \"../src/d.ts\";", "shared();"],
    });
    expect(r).toEqual({ status: 0, stdout: "5 exports checked, none needless or dead\n", stderr: "" });
  });

  it.each([
    ["an indented export", ["  export const lonely = 1;"]],
    ["an export after a comment", ["/* keep */ export const lonely = 1;"]],
    ["an export after another statement", ["const x = 1; export const lonely = x;"]],
  ])("reads %s (S20)", (_, lines) => {
    const r = check({ ...CLEAN, "src/c.ts": lines });
    expect(r).toEqual({ status: 1, stdout: "needless src/c.ts lonely\norphan src/c.ts\n", stderr: "" });
  });

  it("reads an import after another statement (S20)", () => {
    const r = check({
      ...CLEAN,
      "src/c.ts": ["export function lonely(): number {", "  return 1;", "}"],
      "test/c.test.ts": ["const x = 1; import { lonely } from \"../src/c.ts\";", "lonely(x);"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/c.ts lonely\norphan src/c.ts\n", stderr: "" });
  });

  it.each([
    [
      "a second name after a continuation line at column 0",
      ["export const a = 1 +", "2, lonely = 3;"],
      "src/c.ts: export declaration with more than one name: a",
    ],
    ["an indented export it cannot read", ["  export = value;"], "src/c.ts: cannot read: export = value;"],
    [
      "an import it cannot read after a statement",
      ["const a = 1; import x = require(\"./a.ts\");"],
      "src/c.ts: cannot read: import x = require(\"./a.ts\");",
    ],
  ])("exits 2 on %s (S20)", (_, lines, message) => {
    expect(check({ ...CLEAN, "src/c.ts": lines })).toEqual({ status: 2, stdout: "", stderr: `${message}\n` });
  });

  it("does not read import( or import.meta as statements (S20)", () => {
    const r = check({
      ...CLEAN,
      "src/core/index.ts": ["export { b } from \"../b.ts\";", "export const here = import.meta.dirname;"],
      "scripts/load.ts": ["export const load = (url: string) => import(url);"],
    });
    expect(r).toEqual({ status: 0, stdout: "4 exports checked, none needless or dead\n", stderr: "" });
  });

  it.each([
    [
      "a recursive call",
      ["export function testOnly(n: number): number {", "  return n <= 1 ? 1 : n * testOnly(n - 1);", "}"],
    ],
    ["a same-named property key", ["export const testOnly = 2;", "const options = { testOnly: true };", "console.log(options);"]],
    [
      "same-named type members",
      [
        "export const testOnly = 2;",
        "interface Flags {",
        "  other: number;",
        "  testOnly?: boolean;",
        "}",
        "const f: Flags = { other: 1 };",
        "console.log(f);",
      ],
    ],
  ])("does not count %s as a use in its own file (S21)", (_, lines) => {
    const r = check({
      ...CLEAN,
      "src/d.ts": lines,
      "test/d.test.ts": ["import { testOnly } from \"../src/d.ts\";", "console.log(testOnly);"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/d.ts testOnly\norphan src/d.ts\n", stderr: "" });
  });

  it("counts a property value and a shorthand property as uses in its own file (S21)", () => {
    const r = check({
      ...CLEAN,
      "src/core/index.ts": ["export { b } from \"../b.ts\";", "export { options } from \"../d.ts\";"],
      "src/d.ts": ["export const testOnly = 2;", "export const options = { key: testOnly, other: { testOnly } };"],
      "test/d.test.ts": ["import { testOnly } from \"../src/d.ts\";", "console.log(testOnly);"],
    });
    expect(r).toEqual({ status: 0, stdout: "6 exports checked, none needless or dead\n", stderr: "" });
  });

  it.each([
    [
      "a template literal of a test",
      "test/d.test.ts",
      ["const sample = `", "import type { Lonely } from \"../src/d.ts\";", "`;", "console.log(sample);"],
    ],
    ["a comment of src/", "src/core/index.ts", ["export { b } from \"../b.ts\";", "// const { Lonely } = await import(\"../d.ts\");"]],
  ])("does not count an import in %s as a use (S22)", (_, path, lines) => {
    const r = check({ ...CLEAN, "src/d.ts": ["export type Lonely = number;"], [path]: lines });
    expect(r).toEqual({ status: 1, stdout: "needless src/d.ts Lonely\norphan src/d.ts\n", stderr: "" });
  });

  it("passes uses of a renamed re-export on to the original name (S23)", () => {
    const r = check({
      ...CLEAN,
      "src/core/index.ts": ["export { b } from \"../b.ts\";", "export { other } from \"../y.ts\";"],
      "src/x.ts": ["export function f(): number {", "  return 1;", "}", "export function other(): number {", "  return 2;", "}"],
      "src/y.ts": ["export { f as g, other } from \"./x.ts\";"],
      "test/y.test.ts": ["import { g } from \"../src/y.ts\";", "g();"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/x.ts f\n", stderr: "" });
  });

  it("exits 2 on an import of a name the target does not export (S24)", () => {
    const r = check({ ...CLEAN, "test/a.test.ts": ["import { nope } from \"../src/a.ts\";", "nope();"] });
    expect(r).toEqual({ status: 2, stdout: "", stderr: "src/a.ts: imported name nope is not among the exports read from it\n" });
  });

  it("names a src/ file that no other src/ file imports, except the entries (S25)", () => {
    const r = check({
      ...CLEAN,
      "src/cli/madori.mjs": ["const { b } = await import(\"../b.ts\");", "console.log(b);"],
      "src/c.ts": ["const alone = 1;", "console.log(alone);"],
      "scripts/c.ts": ["import \"../src/c.ts\";"],
    });
    expect(r).toEqual({ status: 1, stdout: "orphan src/c.ts\n", stderr: "" });
  });

  it.each([
    ["export namespace", ["export namespace NS {", "  export const x = 1;", "}"], "src/c.ts: cannot read: export namespace NS {"],
    ["export enum", ["export enum Color { Red }"], "src/c.ts: cannot read: export enum Color { Red }"],
    ["export const enum", ["export const enum Color { Red }"], "src/c.ts: cannot read: export const enum Color { Red }"],
  ])("exits 2 on %s (S26)", (_, lines, message) => {
    expect(check({ ...CLEAN, "src/c.ts": lines })).toEqual({ status: 2, stdout: "", stderr: `${message}\n` });
  });

  it("sets noUnusedLocals in tsconfig.json, so G-MD-TYPES fails on an unused import or local (S18)", () => {
    const tsconfig = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
    expect(tsconfig.compilerOptions.noUnusedLocals).toBe(true);
  });

  it("exits 2 when no file is under src/ (S6)", () => {
    const r = check({ "test/a.test.ts": ["const a = 1;"] });
    expect(r).toEqual({ status: 2, stdout: "", stderr: "no tracked .ts or .mjs file under src/\n" });
  });

  it("exits 2 when src/ holds no export (S6)", () => {
    const r = check({ "src/a.ts": ["const a = 1;"] });
    expect(r).toEqual({ status: 2, stdout: "", stderr: "no export under src/\n" });
  });
});
