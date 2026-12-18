import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

function check(tree: Tree, untracked: Tree = {}) {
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
  const r = spawnSync(TSX, [SCRIPT], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const CLEAN: Tree = {
  "src/core/index.ts": ["export { b } from \"../b.ts\";"],
  "src/a.ts": ["export function used(): number {", "  return 1;", "}"],
  "src/b.ts": ["import { used } from \"./a.ts\";", "export const b = used();"],
};

describe("check-exports", () => {
  it("passes a clean tree and prints the number of exports checked (S3)", () => {
    expect(check(CLEAN)).toEqual({ status: 0, stdout: "3 exports checked, none needless or dead\n", stderr: "" });
  });

  it("names an export nobody imports (S1)", () => {
    const r = check({ ...CLEAN, "src/c.ts": ["export function lonely(): void {}", "export type Alone = number;"] });
    expect(r).toEqual({ status: 1, stdout: "needless src/c.ts Alone\nneedless src/c.ts lonely\n", stderr: "" });
  });

  it("names a value only a test imports and its own file does not use (S2)", () => {
    const r = check({
      ...CLEAN,
      "src/d.ts": ["export function testOnly(): number {", "  return 2;", "}"],
      "test/d.test.ts": ["import { testOnly } from \"../src/d.ts\";", "testOnly();"],
    });
    expect(r).toEqual({ status: 1, stdout: "dead src/d.ts testOnly\n", stderr: "" });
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

  it("allows export default outside src/ (S4)", () => {
    const r = check({ ...CLEAN, "scripts/adapter.ts": ["export default function adapter(): void {}"] });
    expect(r).toEqual({ status: 0, stdout: "3 exports checked, none needless or dead\n", stderr: "" });
  });

  it.each([
    ["an inline type import", "src/g.ts", ["import { type T } from \"./f.ts\";"]],
    ["an import type statement", "src/g.ts", ["import type { T } from \"./f.ts\";"]],
    ["a rename with as", "src/g.ts", ["import {", "  type T as Renamed,", "} from \"./f.ts\";"]],
    ["a re-export", "src/core/index.ts", ["export { b } from \"../b.ts\";", "export type { T } from \"../f.ts\";"]],
    ["a destructured await import", "src/g.mjs", ["const { T } = await import(\"./f.ts\");"]],
  ])("counts %s as an import (S5)", (_, path, lines) => {
    const r = check({ ...CLEAN, "src/f.ts": ["export type T = number;"], [path]: lines });
    const total = path === "src/core/index.ts" ? 5 : 4;
    expect(r).toEqual({ status: 0, stdout: `${total} exports checked, none needless or dead\n`, stderr: "" });
  });

  it("reads an untracked file that is not ignored (S16)", () => {
    const r = check(CLEAN, { "src/u.ts": ["export const untracked = 1;"] });
    expect(r).toEqual({ status: 1, stdout: "needless src/u.ts untracked\n", stderr: "" });
  });

  it("exits 2 on a src/ file of another extension (S17)", () => {
    const r = check({ ...CLEAN, "src/x.js": ["export const x = 1;"] });
    expect(r).toEqual({ status: 2, stdout: "", stderr: "src/x.js: not a .ts, .mjs, .json, or .md file\n" });
  });

  it("allows .json and .md files under src/ (S17)", () => {
    const r = check({ ...CLEAN, "src/data.json": ["{}"], "src/core/generated/README.md": ["# Generated"] });
    expect(r).toEqual({ status: 0, stdout: "3 exports checked, none needless or dead\n", stderr: "" });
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
