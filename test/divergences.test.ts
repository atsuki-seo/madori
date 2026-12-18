import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = resolve(import.meta.dirname, "..");

interface Entry {
  case: string;
  type: string;
  test?: string;
}

const entries = (parse(readFileSync(join(ROOT, "conformance/divergences.yaml"), "utf8")) ?? []) as Entry[];

// Full names ("<file> > <describe> > ... > <it>") of the tests vitest collects from `files`, as vitest
// itself names them, so `it.each` names and nesting come out as they run.
function collectedTests(files: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "madori-list-"));
  try {
    const out = join(dir, "list.json");
    const r = spawnSync(join(ROOT, "node_modules/.bin/vitest"), ["list", `--json=${out}`, ...files], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`vitest list failed:\n${r.stderr}`);
    const listed = JSON.parse(readFileSync(out, "utf8")) as { name: string; file: string }[];
    return listed.map((t) => `${relative(ROOT, t.file)} > ${t.name}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("divergences.yaml", () => {
  it("every entry that needs a test names one that exists", () => {
    const named = entries.filter((e) => e.type !== "float-last-unit");
    expect(named.length).toBeGreaterThan(0);
    const files = [...new Set(named.map((e) => e.test?.split(" > ")[0] ?? ""))].filter((f) => f.endsWith(".test.ts"));
    const tests = collectedTests(files);
    // An entry may leave out outer describe blocks (the geom entries name the `it` alone), so it matches
    // a test whose full name ends with the entry's names.
    const exists = (name: string) => {
      const file = name.split(" > ")[0]!;
      const inner = name.slice(file.length + " > ".length);
      return tests.some((t) => t.startsWith(`${file} > `) && (t === name || t.endsWith(` > ${inner}`)));
    };
    expect(named.filter((e) => e.test === undefined || !exists(e.test)).map((e) => `${e.case}: ${e.test}`)).toEqual([]);
  });
});
