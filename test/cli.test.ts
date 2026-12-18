import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { compareExpect, decode, type Fixture, parseFixture, type ValueObject } from "../scripts/lib/fixtures.ts";
import { dumpYaml } from "../src/cli/yaml.ts";
import { Rational } from "../src/core/num/rational.ts";

const CLI = resolve("src/cli/madori.mjs");

function fixture(id: string): Fixture {
  return parseFixture(id, readFileSync(`conformance/fixtures/${id}`, "utf8"));
}

// The files a fixture's evaluator or change-document input reads, by name.
function inputFiles(f: Fixture): Record<string, string> {
  return (f.input as ValueObject).files as Record<string, string>;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "madori-cli-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function put(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function madori(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const read = (path: string) => readFileSync(join(dir, path), "utf8");
// Output YAML as the comparison reads it (YAML 1.2; integers stay exact).
const readValue = (path: string) => decode(parse(read(path), { version: "1.2", intAsBigInt: true }));
const readPlain = (path: string) => parse(read(path), { version: "1.2", intAsBigInt: true }) as ValueObject;

// Every file under the temp directory, so a test can say nothing else was written.
function files(sub = ""): string[] {
  return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(sub, e.name)) : [join(sub, e.name)],
  );
}

function expectMatches(f: Fixture, path: string): void {
  expect(compareExpect(f, { ok: readValue(path) })).toMatchObject({ match: true });
}

const MINIMAL = inputFiles(fixture("evaluate/example-minimal_1k.json"))["minimal_1k.yaml"]!;

describe("madori evaluate (S72)", () => {
  it("writes build/<name>.resolved.yaml next to the source, dropping .src", () => {
    put("ex/minimal_1k.src.yaml", MINIMAL);
    const r = madori("evaluate", "ex/minimal_1k.src.yaml");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(join("ex", "build", "minimal_1k.resolved.yaml"));
    expect(files().sort()).toEqual([join("ex", "build", "minimal_1k.resolved.yaml"), join("ex", "minimal_1k.src.yaml")]);
    expectMatches(fixture("evaluate/example-minimal_1k.json"), "ex/build/minimal_1k.resolved.yaml");
  });

  it("writes to the given output path", () => {
    put("minimal_1k.yaml", MINIMAL);
    expect(madori("evaluate", "minimal_1k.yaml", "out/doc.yaml").status).toBe(0);
    expect(files().sort()).toEqual([join("minimal_1k.yaml"), join("out", "doc.yaml")]);
    expectMatches(fixture("evaluate/example-minimal_1k.json"), "out/doc.yaml");
  });

  it("applies a change document to build/<name>.resolved.yaml, dropping .changes", () => {
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(`ex/${name}`, text);
    const r = madori("evaluate", "--changes", "ex/apartment_reform.changes.yaml");
    expect(r.status).toBe(0);
    expect(existsSync(join(dir, "ex/build/apartment_reform.resolved.yaml"))).toBe(true);
    expectMatches(f, "ex/build/apartment_reform.resolved.yaml");
  });

  it("writes a change document's result to the given output path", () => {
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(name, text);
    expect(madori("evaluate", "--changes", "apartment_reform.changes.yaml", "reform.yaml").status).toBe(0);
    expectMatches(f, "reform.yaml");
  });
});

// minimal_1k with a unit count and a cooktop fuel as parameters.
const PARAMETRIZED = MINIMAL.replace('madori: "1.0"\n', 'madori: "1.0"\nparams:\n  per_floor: 2\n  kitchen: {choices: [ih, gas], value: ih}\n')
  .replace("spec: {fuel: ih, burners: 1}", "spec: {fuel: =kitchen, burners: 1}")
  .replace(
    /    units:\n[\s\S]*$/,
    '    units:\n      - repeat: {n: "1..per_floor"}\n        id: u10{n}\n        room_number: "10{n}"\n        type: type_1k\n        mirror: =n % 2 == 0\n        floor: 1\n        north_deg: 0\n',
  );

describe("madori evaluate with an input inside build/", () => {
  it("writes to build/ under the input's directory, like the reference evaluator (not beside it, as build does)", () => {
    put("ex/build/minimal_1k.src.yaml", MINIMAL);
    expect(madori("evaluate", "ex/build/minimal_1k.src.yaml").status).toBe(0);
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(`ex/build/${name}`, text);
    expect(madori("evaluate", "--changes", "ex/build/apartment_reform.changes.yaml").status).toBe(0);
    expect(files().filter((p) => p.endsWith(".resolved.yaml")).sort()).toEqual(
      ["ex/build/build/apartment_reform.resolved.yaml", "ex/build/build/minimal_1k.resolved.yaml"].map((p) => join(p)),
    );
  });
});

describe("madori evaluate --param (S98)", () => {
  type Fixtures = { id: string; spec: { fuel: unknown } }[];
  type Doc = {
    buildings: { units: unknown[]; unit_types: { levels: { fixtures: Fixtures }[] }[] }[];
    provenance: { params: Record<string, unknown> };
  };
  const units = (d: Doc) => d.buildings[0]!.units.length;
  const fuel = (d: Doc) => d.buildings[0]!.unit_types[0]!.levels[0]!.fixtures.find((x) => x.id === "hob")!.spec.fuel;

  it("reads a value as YAML, so a number stays a number", () => {
    put("p.src.yaml", PARAMETRIZED);
    expect(madori("evaluate", "p.src.yaml").status).toBe(0);
    const before = readPlain("build/p.resolved.yaml") as unknown as Doc;
    expect(units(before)).toBe(2);

    const r = madori("evaluate", "p.src.yaml", "--param", "per_floor=8", "--param", "kitchen=gas");
    expect(r.status).toBe(0);
    const after = readPlain("build/p.resolved.yaml") as unknown as Doc;
    expect(units(after)).toBe(8);
    expect(after.provenance.params.per_floor).toBe(8n);
    expect(after.provenance.params.kitchen).toBe("gas");
    expect(fuel(after)).toBe("gas");
  });

  it("accepts --param before the source and the output path", () => {
    put("p.src.yaml", PARAMETRIZED);
    expect(madori("evaluate", "--param", "per_floor=3", "p.src.yaml", "o.yaml").status).toBe(0);
    expect(units(readPlain("o.yaml") as unknown as Doc)).toBe(3);
  });
});

describe("failed commands write no output (S78, S82)", () => {
  it("an evaluation error exits 1 with the rule code (S23)", () => {
    put("p.src.yaml", PARAMETRIZED);
    const r = madori("evaluate", "p.src.yaml", "--param", "nosuch=1");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("EVL-02");
    expect(files()).toEqual(["p.src.yaml"]);
    expect(madori("evaluate", "p.src.yaml", "out.yaml", "--param", "nosuch=1").status).toBe(1);
    expect(files()).toEqual(["p.src.yaml"]);
  });

  it("a change document error exits 1 with the rule code", () => {
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(name, text);
    put("apartment.yaml", `${inputFiles(f)["apartment.yaml"]}\n# edited\n`);
    const r = madori("evaluate", "--changes", "apartment_reform.changes.yaml");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("CHG-02");
    expect(existsSync(join(dir, "build"))).toBe(false);
  });

  it("building a non-conformant document exits 1 with its errors", () => {
    put("bad.yaml", MINIMAL.replace("ref: u101", "ref: u999"));
    for (const out of [[], ["out.yaml"]]) {
      const r = madori("build", "bad.yaml", ...out);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/error [A-Z0-9]+-\d+/);
      expect(files()).toEqual(["bad.yaml"]);
    }
  });

  it("a change document whose result does not validate (CHG-04) writes nothing, even with an output path", () => {
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(name, text);
    put(
      "apartment_reform.changes.yaml",
      `${inputFiles(f)["apartment_reform.changes.yaml"]}  - {op: set, target: type_1k/room, path: kind, value: 5}\n`,
    );
    const before = files().sort();
    for (const out of [[], ["out.yaml"], ["build/apartment_reform.resolved.yaml"]]) {
      const r = madori("evaluate", "--changes", "apartment_reform.changes.yaml", ...out);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("CHG-04");
      expect(files().sort()).toEqual(before);
    }
  });

  it("a missing input exits 1", () => {
    for (const args of [["evaluate", "none.yaml"], ["evaluate", "--changes", "none.yaml"], ["build", "none.yaml"]]) {
      const r = madori(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("none.yaml");
    }
    expect(files()).toEqual([]);
  });
});

describe("inputs that cannot be read print a rule code (S12)", () => {
  const code = (r: { stdout: string; stderr: string }, c: string) => expect(`${r.stdout}${r.stderr}`).toMatch(new RegExp(`\\b${c}\\b`));

  it("evaluate prints EVL-09 for a missing entry, an entry that is a directory, and an import that is one", () => {
    mkdirSync(join(dir, "adir"));
    put("imp.yaml", 'madori: "1.0"\nimports:\n  mx: {path: adir, sha256: "00"}\n');
    for (const src of ["none.yaml", "adir", "imp.yaml"]) {
      const r = madori("evaluate", src, "out.yaml");
      expect(r.status, src).toBe(1);
      code(r, "EVL-09");
    }
    expect(files()).toEqual(["imp.yaml"]);
  });

  it("evaluate --changes prints CHG-01 for a missing change document and CHG-02 for a missing base", () => {
    let r = madori("evaluate", "--changes", "none.yaml", "out.yaml");
    expect(r.status).toBe(1);
    code(r, "CHG-01");
    put("c.yaml", 'madori_changes: "1.0"\nbase: {path: adir, sha256: "00"}\nchanges: []\n');
    mkdirSync(join(dir, "adir"));
    r = madori("evaluate", "--changes", "c.yaml", "out.yaml");
    expect(r.status).toBe(1);
    code(r, "CHG-02");
  });

  it("validate and build print EVL-09 for a file they cannot read and SCH-01 for YAML that is not a table", () => {
    mkdirSync(join(dir, "adir"));
    put("list.yaml", "- 1\n- 2\n");
    for (const [doc, c] of [["none.yaml", "EVL-09"], ["adir", "EVL-09"], ["list.yaml", "SCH-01"]] as const) {
      for (const command of ["validate", "build"]) {
        const r = madori(command, doc);
        expect(r.status, `${command} ${doc}`).toBe(1);
        code(r, c);
      }
    }
  });
});

describe("output the reader takes back (S23, S26)", () => {
  // 600 fields of 1,000,000 characters each pass V8's string limit of about 2^29 characters; every
  // limit of the core holds.
  it("exits 1 with EVL-06 when the output is longer than a JavaScript string, and writes nothing", () => {
    const fields = Array.from({ length: 600 }, (_, i) => `a${i}: "{v}"`).join(", ");
    put("big.yaml", `madori: "1.0"\nsite: {x: [{repeat: {v: ["${"{1:1000}".repeat(1000)}"]}, ${fields}}]}\n`);
    const r = madori("evaluate", "big.yaml", "out.yaml");
    expect([r.status, r.stderr]).toEqual([1, `error: EVL-06 the output is larger than this implementation can write (a limit of this implementation, not of SPEC)\n`]);
    expect(files()).toEqual(["big.yaml"]);
  }, 60_000);

  const lists = (n: number) => `${"[".repeat(n)}1${"]".repeat(n)}`;
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  // Each input reads within 256 levels, and the deepest output is 256. The parameter's lists sit inside 3
  // collections (the document, provenance, params), and the lists under ext inside 10 (the document,
  // buildings, the building, unit_types, the type, levels, the level, the fixtures or spaces, the
  // element, ext).
  const cases: [string, (n: number) => string[], number, string][] = [
    ["a parameter", (n) => (put("p.yaml", `madori: "1.0"\nparams: {a: ${lists(n)}}\n`), ["evaluate", "p.yaml", "out.yaml"]), 253, "EVL-12"],
    [
      "a fixture's ext in a component",
      (n) => (
        put(
          "c.yaml",
          `madori: "1.0"\ncomponents:\n  c:\n    fixtures: [{id: f, ext: {com.example: ${lists(n)}}}]\nbuildings:\n  - id: b\n    unit_types:\n      - id: t\n        levels:\n          - id: l\n            include:\n              - {component: c, as: a}\n`,
        ),
        ["evaluate", "c.yaml", "out.yaml"]
      ),
      246,
      "EVL-12",
    ],
    [
      "a set change",
      (n) => {
        put("b.yaml", MINIMAL);
        put("ch.yaml", `madori_changes: "1.0"\nbase: {path: b.yaml, sha256: "${sha(MINIMAL)}"}\nchanges:\n  - {op: set, target: type_1k/room, path: ext, value: {com.example: ${lists(n)}}}\n`);
        return ["evaluate", "--changes", "ch.yaml", "out.yaml"];
      },
      246,
      "CHG-04",
    ],
  ];

  it.each(cases)("writes %s as deep as validate and build read, and rejects one level more", (_name, command, deepest, c) => {
    expect(madori(...command(deepest)).status).toBe(0);
    for (const reader of ["validate", "build"]) {
      const r = madori(reader, "out.yaml");
      expect(`${r.stdout}${r.stderr}`, reader).toMatch(/out\.yaml: (cannot build a document with validation errors|\d+ errors)|-> /);
      expect(`${r.stdout}${r.stderr}`, reader).not.toMatch(/EVL-12|nests more/);
    }
    rmSync(join(dir, "out.yaml"));
    const r = madori(...command(deepest + 1));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${c} at []`);
    expect(r.stderr).toContain("nests more than 256 deep");
    expect(existsSync(join(dir, "out.yaml"))).toBe(false);
  });
});

describe("madori validate (S53)", () => {
  it("prints the issues and exits 0 when no document has an error", () => {
    put("1r.yaml", inputFiles(fixture("evaluate/example-1r.json"))["1r.yaml"]!);
    put("minimal_1k.yaml", MINIMAL);
    const r = madori("validate", "1r.yaml", "minimal_1k.yaml");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("1r.yaml: 0 errors, 10 warnings, 0 info");
    expect(r.stdout).toContain("warning EDG-02");
    expect(r.stdout).toContain("minimal_1k.yaml: 0 errors, 0 warnings, 0 info");
  });

  it("exits 1 when any document has an error, and still reports every document", () => {
    put("bad.yaml", MINIMAL.replace("ref: u101", "ref: u999"));
    put("good.yaml", MINIMAL);
    const r = madori("validate", "bad.yaml", "good.yaml");
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^bad\.yaml: [1-9]\d* errors/m);
    expect(r.stdout).toMatch(/^ {2}error [A-Z0-9]+-\d+ /m);
    expect(r.stdout).toContain("good.yaml: 0 errors");
    expect(files().sort()).toEqual(["bad.yaml", "good.yaml"]);
  });

  it("validates the remaining documents after one that cannot be read", () => {
    put("good.yaml", MINIMAL);
    const r = madori("validate", "none.yaml", "good.yaml");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("none.yaml: EVL-09 the document none.yaml does not exist");
    expect(r.stdout).toContain("good.yaml: 0 errors, 0 warnings, 0 info");
  });

  it("exits 1 on a file that cannot be read", () => {
    put("good.yaml", MINIMAL);
    const r = madori("validate", "good.yaml", "none.yaml");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("none.yaml: EVL-09 the document none.yaml does not exist");
  });
});

describe("madori build (S72)", () => {
  it("writes build/<name>.build.yaml next to the source", () => {
    put("ex/minimal_1k.yaml", MINIMAL);
    const r = madori("build", "ex/minimal_1k.yaml");
    expect(r.status).toBe(0);
    expect(files().sort()).toEqual([join("ex", "build", "minimal_1k.build.yaml"), join("ex", "minimal_1k.yaml")]);
    expectMatches(fixture("build/example-minimal_1k.json"), "ex/build/minimal_1k.build.yaml");
  });

  it("writes beside an input that is already in build/, dropping .resolved", () => {
    put("ex/minimal_1k.src.yaml", MINIMAL);
    expect(madori("evaluate", "ex/minimal_1k.src.yaml").status).toBe(0);
    expect(madori("build", "ex/build/minimal_1k.resolved.yaml").status).toBe(0);
    expect(files().sort()).toEqual(
      ["ex/build/minimal_1k.build.yaml", "ex/build/minimal_1k.resolved.yaml", "ex/minimal_1k.src.yaml"].map((p) => join(p)),
    );
    const out = readPlain("ex/build/minimal_1k.build.yaml") as { build: { source: string } };
    expect(out.build.source).toBe("minimal_1k.resolved.yaml");
  });

  it("writes to the given output path", () => {
    put("minimal_1k.yaml", MINIMAL);
    expect(madori("build", "minimal_1k.yaml", "o/b.yaml").status).toBe(0);
    expectMatches(fixture("build/example-minimal_1k.json"), "o/b.yaml");
  });
});

describe("output YAML", () => {
  it("writes numbers as exact integers or decimals, without exponents", () => {
    const data = { a: 1e-7, b: 1e21, c: Rational.of(11n, 5n), d: 5n, e: 60.0327, f: [0.5, 2n] };
    expect(dumpYaml(data, "numbers-up-to-4")).toBe(
      "a: 0.0000001\nb: 1000000000000000000000\nc: 2.2\nd: 5\ne: 60.0327\nf: [0.5, 2]\n",
    );
  });

  it("refuses a number that has no finite decimal", () => {
    expect(() => dumpYaml({ third: Rational.of(1n, 3n) }, "numbers-up-to-4")).toThrow(/finite decimal/);
  });

  it("quotes strings that a YAML 1.1 reader would take for another type", () => {
    const strings = { a: "yes", b: "on", c: "2025-04-01", d: "010", e: "1e3", f: "1.0", g: "null" };
    expect(parse(dumpYaml(strings, "scalars-up-to-12"), { version: "1.1" })).toEqual(strings);
    expect(parse(dumpYaml(strings, "scalars-up-to-12"), { version: "1.2" })).toEqual(strings);
  });
});

describe("usage", () => {
  it("exits 1 with the usage on a bad command line", () => {
    for (const args of [[], ["nosuch"], ["evaluate"], ["build"], ["validate"], ["evaluate", "a.yaml", "--param", "x"]]) {
      const r = madori(...args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("usage:");
    }
  });

  it("exits 1 with the usage on an extra argument, and writes nothing", () => {
    put("minimal_1k.yaml", MINIMAL);
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(name, text);
    const before = files().sort();
    for (const args of [
      ["evaluate", "minimal_1k.yaml", "o.yaml", "extra.yaml"],
      ["evaluate", "--changes", "apartment_reform.changes.yaml", "o.yaml", "extra.yaml"],
      ["build", "minimal_1k.yaml", "o.yaml", "extra.yaml"],
    ]) {
      const r = madori(...args);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr).toContain("usage:");
      expect(files().sort()).toEqual(before);
    }
  });

  it("exits 1 with the usage on --changes with --param, and writes nothing", () => {
    const f = fixture("changes/example-apartment_reform.changes.json");
    for (const [name, text] of Object.entries(inputFiles(f))) put(name, text);
    const before = files().sort();
    for (const args of [
      ["evaluate", "--changes", "apartment_reform.changes.yaml", "--param", "x=1"],
      ["evaluate", "--param", "x=1", "--changes", "apartment_reform.changes.yaml", "o.yaml"],
    ]) {
      const r = madori(...args);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr).toContain("usage:");
      expect(files().sort()).toEqual(before);
    }
  });
});
