import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
  it("every entry that needs a test names one that exists", { timeout: 60_000 }, () => {
    const named = entries.filter((e) => e.type !== "float-last-unit");
    expect(named.length).toBeGreaterThan(0);
    const files = [...new Set(named.map((e) => e.test?.split(" > ")[0] ?? ""))].filter((f) => f.endsWith(".test.ts"));
    const tests = collectedTests(files);
    // An entry may leave out outer describe blocks (the geom entries name the `it` alone), so it matches
    // a test whose full name ends with the entry's names.
    // `vitest list` reports `it.each` tests by their template ("rejects %s with EVL-12") with quotes
    // escaped, so a listed name with placeholders matches any expansion of them (the expanded argument
    // itself is not checked). An entry may leave out
    // outer describe blocks (the geom entries name the `it` alone), so it may match any trailing part of
    // a listed name.
    const pattern = (listed: string) =>
      new RegExp(
        `^${listed
          .replaceAll('\\"', '"')
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace(/%[sdifjo#]/g, "(?:(?! > ).)+")}$`,
      );
    const exists = (name: string) => {
      const file = name.split(" > ")[0]!;
      const inner = name.slice(file.length + " > ".length);
      return tests.some((t) => {
        if (!t.startsWith(`${file} > `)) return false;
        const parts = t.slice(file.length + " > ".length).split(" > ");
        return parts.some((_, k) => pattern(parts.slice(k).join(" > ")).test(inner));
      });
    };
    expect(named.filter((e) => e.test === undefined || !exists(e.test)).map((e) => `${e.case}: ${e.test}`)).toEqual([]);
  });

  // A test of that name may still check another input, so its file must name the case it reads
  // (plan gate-hardening D5). The match is on the whole file's text, so a comment holding the path
  // also passes; that the named test runs the fixture is left to review.
  it("every named test file holds the entry's fixture path", () => {
    const named = entries.filter((e) => e.type !== "float-last-unit");
    expect(named.length).toBeGreaterThan(0);
    const holds = (e: Entry) => {
      const file = join(ROOT, e.test?.split(" > ")[0] ?? "");
      return e.test !== undefined && existsSync(file) && readFileSync(file, "utf8").includes(e.case.replace(/\.json$/, ""));
    };
    expect(named.filter((e) => !holds(e)).map((e) => `${e.case}: ${e.test}`)).toEqual([]);
  });
});
