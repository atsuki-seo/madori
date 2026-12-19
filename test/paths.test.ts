import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blankCommentsAndLiterals, forms, gitFiles, resolveImport } from "../scripts/lib/imports.ts";
import { resolvePath } from "../src/core/data/paths.ts";

describe("resolvePath", () => {
  it.each([
    ["a/b.yaml", "c.yaml", "a/c.yaml"],
    ["a/b.yaml", "../c.yaml", "c.yaml"],
    ["a/b.yaml", "./c.yaml", "a/c.yaml"],
    ["a/b.yaml", "x//y", "a/x/y"],
    ["a.yaml", "../../c.yaml", "../../c.yaml"],
    ["a/b.yaml", "../../c.yaml", "../c.yaml"],
    ["a/b.yaml", "/c.yaml", "/c.yaml"],
    ["a/b.yaml", "/../c.yaml", "/c.yaml"],
    ["/d.yaml", "../c.yaml", "/c.yaml"],
    ["a.yaml", "a/../../c.yaml", "../c.yaml"],
    ["d.yaml", "x/..", ""],
    ["a/b.yaml", "lib/", "a/lib"],
  ])("resolves %j + %j to %j", (fromFile, rel, expected) => {
    expect(resolvePath(fromFile, rel)).toBe(expected);
  });
});

describe("helper homes", () => {
  const HOMES: Readonly<Record<string, string>> = {
    field: "src/core/data/access.ts",
    list: "src/core/data/access.ts",
    nearestDouble: "src/core/data/numbers.ts",
    toDouble: "src/core/data/numbers.ts",
    resolvePath: "src/core/data/paths.ts",
    gcd: "src/core/num/rational.ts",
    sign: "src/core/geom/exact.ts",
    cross: "src/core/geom/exact.ts",
    qCmp: "src/core/geom/exact.ts",
    coplanar: "src/core/validate/heights.ts",
  };
  const exported = new Map<string, string[]>();
  const importedFrom: [file: string, name: string, target: string | undefined][] = [];
  const listed = new Set(gitFiles());
  for (const file of gitFiles("src/core").filter((f) => f.endsWith(".ts"))) {
    const text = readFileSync(file, "utf8");
    const names: string[] = [];
    for (const form of forms(text, blankCommentsAndLiterals(text), true)) {
      if (form.kind === "declaration") names.push(form.name);
      else if (form.kind === "reexport") names.push(...form.items.map(([, alias]) => alias));
      else if (form.kind === "import") {
        const target = resolveImport(listed, file, form.spec);
        importedFrom.push(...form.names.map((n): [string, string, string | undefined] => [file, n, target]));
      }
    }
    exported.set(file, names);
  }

  it("build/issues.ts exports only BuildIssue and drv", () => {
    expect(exported.get("src/core/build/issues.ts")?.toSorted()).toEqual(["BuildIssue", "drv"]);
  });

  it("each helper is exported only from its home", () => {
    const found = [...exported].flatMap(([file, names]) => names.filter((n) => Object.hasOwn(HOMES, n)).map((n) => [n, file]));
    expect(found.toSorted()).toEqual(Object.entries(HOMES).toSorted());
  });

  // Exports alone would miss a copy kept private or written as an arrow function, so every top-level
  // function, const, or let of the blanked source counts.
  it("no file but a helper's home declares it at the top level, exported or not", () => {
    const retired = ["elements", "normalize"];
    const strays: [string, string][] = [];
    for (const file of gitFiles("src/core").filter((f) => f.endsWith(".ts"))) {
      const code = blankCommentsAndLiterals(readFileSync(file, "utf8"));
      for (const m of code.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*[=:])/gm)) {
        const name = m[1] ?? m[2]!;
        if (retired.includes(name) || (Object.hasOwn(HOMES, name) && HOMES[name] !== file)) strays.push([file, name]);
      }
    }
    expect(strays).toEqual([]);
  });

  it("only validate/schema.ts imports nearestDouble; the rest of the core converts through toDouble", () => {
    expect(importedFrom.filter(([, name]) => name === "nearestDouble").map(([file]) => file)).toEqual(["src/core/validate/schema.ts"]);
  });

  it("each helper is imported only from its home", () => {
    const strays = importedFrom.filter(([, name, target]) => Object.hasOwn(HOMES, name) && target !== HOMES[name]);
    expect(strays).toEqual([]);
  });
});
