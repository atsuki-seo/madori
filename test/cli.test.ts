import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  if (existsSync(join(dir, "ro"))) chmodSync(join(dir, "ro"), 0o755);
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

// Every file and directory under the temp directory, directories with a trailing "/".
function tree(sub = ""): string[] {
  return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? [`${join(sub, e.name)}/`, ...tree(join(sub, e.name))] : [join(sub, e.name)],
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

// The four usages as README writes them.
const USAGE_LINES = [
  "madori evaluate <src> [out] [--param name=value ...]",
  "madori evaluate --changes <changes> [out]",
  "madori validate <doc> [<doc> ...]",
  "madori build <doc> [out]",
];

describe("command-line arguments", () => {
  // A document, a parametrized source, a change document with its base, and a directory; returns the files.
  function setUp(): string[] {
    put("m.yaml", MINIMAL);
    put("p.src.yaml", PARAMETRIZED);
    for (const [name, text] of Object.entries(inputFiles(fixture("changes/example-apartment_reform.changes.json")))) put(name, text);
    mkdirSync(join(dir, "adir"));
    return tree().sort();
  }

  // S7: exit 1, the message and the usage on stderr, nothing on stdout, and no file written.
  function expectUsageError(args: string[], named: string): void {
    const before = setUp();
    const r = madori(...args);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    const [message, ...rest] = r.stderr.split("\n");
    expect(message).toContain(named);
    expect(rest[0]).toBe("usage:");
    for (const line of USAGE_LINES) expect(r.stderr).toContain(line);
    expect(tree().sort()).toEqual(before);
  }

  it.each(["__proto__", "constructor"])("--param %s=7 is EVL-02 for a document that lacks the name (S1)", (name) => {
    put("m.yaml", MINIMAL);
    const r = madori("evaluate", "m.yaml", "o.yaml", "--param", `${name}=7`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`EVL-02 at ["params","${name}"]`);
    expect(files()).toEqual(["m.yaml"]);
  });

  it.each(["__proto__", "constructor"])("a document that declares the parameter %s receives the --param value (S1)", (name) => {
    put("d.yaml", `madori: "1.0"\nparams:\n  ${name}: 5\nlisting: {title: "v{${name}}"}\n`);
    expect(madori("evaluate", "d.yaml", "o.yaml").status).toBe(0);
    expect(read("o.yaml")).toContain("  title: v5\n");
    expect(madori("evaluate", "d.yaml", "o.yaml", "--param", `${name}=7`).status).toBe(0);
    expect(read("o.yaml")).toContain("  title: v7\n");
    expect(read("o.yaml")).toContain(`  params:\n    ${name}: 7\n`);
  });

  it.each([
    [["evaluate", "p.src.yaml", "--param", "per_floor=3", "--param", "per_floor=8"]],
    [["evaluate", "p.src.yaml", "o.yaml", "--param", "per_floor=3", "--param", "per_floor=3"]],
    [["evaluate", "--param", "per_floor=3", "p.src.yaml", "--param", "kitchen=gas", "--param", "per_floor=8"]],
  ])("the same --param name twice is a usage error naming it: %j (S2)", (args) => {
    expectUsageError(args, "per_floor");
  });

  it.each([
    [["evaluate", "--paramm", "per_floor=3", "p.src.yaml"], "--paramm"],
    [["evaluate", "p.src.yaml", "--paramm", "per_floor=3"], "--paramm"],
    [["evaluate", "-x", "m.yaml"], "-x"],
    [["evaluate", "m.yaml", "-x"], "-x"],
    [["evaluate", "m.yaml", "o.yaml", "-x"], "-x"],
    [["evaluate", "--changes", "apartment_reform.changes.yaml", "-x"], "-x"],
    [["evaluate", "--changes", "-x", "apartment_reform.changes.yaml"], "-x"],
    [["validate", "-x", "m.yaml"], "-x"],
    [["validate", "m.yaml", "--paramm"], "--paramm"],
    [["build", "-x", "m.yaml"], "-x"],
    [["build", "m.yaml", "--paramm"], "--paramm"],
    [["build", "m.yaml", "o.yaml", "-"], "-"],
    [["evaluate", "--param=per_floor=3", "p.src.yaml"], "--param=per_floor=3"],
    [["evaluate", "p.src.yaml", "-"], "-"],
    [["evaluate", "-", "o.yaml"], "-"],
    [["evaluate", "--", "-m.yaml"], "--"],
    [["evaluate", "m.yaml", "--", "o.yaml"], "--"],
    [["validate", "--", "m.yaml"], "--"],
    [["build", "m.yaml", "-"], "-"],
  ])("an unknown option is a usage error wherever it stands: %j (S3)", (args, named) => {
    expectUsageError(args, `unknown option ${named}`);
  });

  it.each([
    [["evaluate", "m.yaml", "--changes"]],
    [["evaluate", "m.yaml", "o.yaml", "--changes"]],
    [["evaluate", "--changes", "apartment_reform.changes.yaml", "--changes"]],
    [["evaluate", "--changes", "--changes", "apartment_reform.changes.yaml"]],
    [["evaluate", "--param", "per_floor=3", "--changes", "apartment_reform.changes.yaml"]],
    [["validate", "--changes", "apartment_reform.changes.yaml"]],
    [["build", "--changes", "apartment_reform.changes.yaml"]],
  ])("--changes anywhere but right after evaluate is a usage error: %j (S4)", (args) => {
    expectUsageError(args, "--changes");
  });

  it.each([
    [["build", "m.yaml", "--param", "per_floor=3"]],
    [["build", "--param", "per_floor=3", "m.yaml", "o.yaml"]],
    [["validate", "m.yaml", "--param", "per_floor=3"]],
    [["validate", "--param", "per_floor=3", "m.yaml"]],
    [["evaluate", "--changes", "apartment_reform.changes.yaml", "--param", "per_floor=3"]],
    [["evaluate", "--changes", "apartment_reform.changes.yaml", "o.yaml", "--param", "per_floor=3"]],
  ])("--param with build, validate, or --changes is a usage error: %j (S5)", (args) => {
    expectUsageError(args, "--param");
  });

  it.each([
    [["evaluate", "p.src.yaml", "--param", "=5"]],
    [["evaluate", "p.src.yaml", "--param", "per_floor"]],
    [["evaluate", "p.src.yaml", "--param"]],
    [["evaluate", "p.src.yaml", "o.yaml", "--param"]],
  ])("--param without name=value is a usage error: %j", (args) => {
    expectUsageError(args, "--param needs name=value");
  });

  it.each([
    ["a=b=c", "title: vb=c", "a: b=c"],
    ["a==1+1", "title: v2", "a: 2"],
  ])("--param %s names the parameter up to the first = and gives the rest as its value (S14)", (pair, title, param) => {
    put("a.yaml", 'madori: "1.0"\nparams:\n  a: 1\nlisting: {title: "v{a}"}\n');
    expect(madori("evaluate", "a.yaml", "o.yaml", "--param", pair).status).toBe(0);
    expect(read("o.yaml")).toContain(`\n  ${title}\n`);
    expect(read("o.yaml")).toContain(`\n  params:\n    ${param}\n`);
  });

  it("--param a= gives the value null, which a parameter cannot hold (S14)", () => {
    put("a.yaml", 'madori: "1.0"\nparams:\n  a: 1\nlisting: {title: t}\n');
    const r = madori("evaluate", "a.yaml", "o.yaml", "--param", "a=");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^evaluation error: EVL-03 at \["params","a"\]: .*\bnull\b/);
    expect(tree()).toEqual(["a.yaml"]);
  });

  const helpCases = ["--help", "-h"].flatMap((flag) =>
    [
      [flag],
      ["evaluate", flag],
      ["evaluate", flag, "m.yaml"],
      ["evaluate", "m.yaml", flag],
      ["evaluate", "m.yaml", "o.yaml", flag],
      ["evaluate", "p.src.yaml", "--param", "per_floor=3", flag],
      ["evaluate", "--changes", flag],
      ["evaluate", "--changes", "apartment_reform.changes.yaml", flag],
      ["validate", flag],
      ["validate", "m.yaml", flag],
      ["build", flag, "m.yaml"],
      ["build", "m.yaml", flag],
      ["build", "m.yaml", "o.yaml", flag],
      ["nosuch", flag],
      ["evaluate", "m.yaml", "-x", flag],
      ["evaluate", "p.src.yaml", "--param", flag],
      ["evaluate", "--param", flag, "p.src.yaml"],
      ["evaluate", "--changes", "--changes", flag],
      ["build", "--paramm", flag],
      ["-x", flag],
      [flag, "nosuch"],
    ].map((args) => [args]),
  );

  it.each(helpCases)("prints the usage to stdout, exits 0, and runs nothing: %j (S6)", (args) => {
    const before = setUp();
    const r = madori(...args);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout.split("\n")[0]).toBe("usage:");
    for (const line of USAGE_LINES) expect(r.stdout).toContain(line);
    expect(tree().sort()).toEqual(before);
  });

  it.each([
    [["evaluate", "e.yaml"], "EVL-12"],
    [["evaluate", "e.yaml", "o.yaml"], "EVL-12"],
    [["evaluate", "--changes", "e.yaml"], "CHG-01"],
    [["evaluate", "--changes", "e.yaml", "o.yaml"], "CHG-01"],
    [["validate", "e.yaml"], "SCH-01"],
    [["build", "e.yaml"], "SCH-01"],
    [["build", "e.yaml", "o.yaml"], "SCH-01"],
  ])("an empty input file exits 1 with a rule code: %j (S8)", (args, code) => {
    put("e.yaml", "");
    const r = madori(...args);
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toMatch(new RegExp(`(^|\\n)(evaluation error: |error: |e\\.yaml: )${code} `));
    expect(tree()).toEqual(["e.yaml"]);
  });

  // Each case names the output path, or none for the default output under a file named build.
  const unwritable: [string[], string | undefined][] = [
    [["evaluate", "m.yaml"], "adir"],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], "adir"],
    [["build", "m.yaml"], "adir"],
    [["evaluate", "m.yaml"], "m.yaml/o.yaml"],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], "m.yaml/sub/o.yaml"],
    [["build", "m.yaml"], "m.yaml/sub/o.yaml"],
    [["evaluate", "m.yaml"], "ro/o.yaml"],
    [["build", "m.yaml"], "ro/new/o.yaml"],
    [["evaluate", "m.yaml"], `new/sub/${"a".repeat(300)}.yaml`],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], `new/${"a".repeat(300)}.yaml`],
    [["build", "m.yaml"], `new/sub/${"a".repeat(300)}.yaml`],
    [["evaluate", "m.yaml"], undefined],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], undefined],
    [["build", "m.yaml"], undefined],
  ];

  it.each(unwritable)("an output path that cannot be written exits 1, says so, and leaves no new directory: %j %s (S9)", (args, out) => {
    setUp();
    mkdirSync(join(dir, "ro"), { mode: 0o555 });
    if (out === undefined) put("build", "a file\n");
    const before = tree().sort();
    const r = madori(...args, ...(out === undefined ? [] : [out]));
    const shown = out ?? join("build", args.includes("build") ? "m.build.yaml" : args.includes("m.yaml") ? "m.resolved.yaml" : "apartment_reform.resolved.yaml");
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.startsWith(`error: cannot write ${shown}: `), r.stderr).toBe(true);
    expect(r.stderr.split("\n")).toHaveLength(2);
    expect(tree().sort()).toEqual(before);
  });

  it("creates the missing directories above an output path", () => {
    put("m.yaml", MINIMAL);
    expect(madori("evaluate", "m.yaml", "new/sub/o.yaml").status).toBe(0);
    expect(tree().sort()).toEqual(["m.yaml", "new/", "new/sub/", "new/sub/o.yaml"]);
  });

  it.each([
    [["evaluate", "s.yaml"], "s.yaml"],
    [["evaluate", "s.yaml"], "./s.yaml"],
    [["evaluate", "s.yaml"], "link.yaml"],
    [["evaluate", "s.yaml"], "libs/../s.yaml"],
    [["evaluate", "s.yaml"], "libs/x.yaml"],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], "apartment_reform.changes.yaml"],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], "apartment.yaml"],
    [["evaluate", "--changes", "apartment_reform.changes.yaml"], "base-link.yaml"],
    [["build", "m.yaml"], "m.yaml"],
    [["build", "m.yaml"], "link.yaml"],
    [["evaluate", "s.yaml"], "hard.yaml"],
    [["build", "m.yaml"], "mhard.yaml"],
    [["evaluate", "link.yaml"], "s.yaml"],
  ])("an output path that is an input of the command exits 1 and writes nothing: %j %s (S13)", (args, out) => {
    setUp();
    const lib = 'madori_library: "1.0"\ncomponents: {}\n';
    put("libs/x.yaml", lib);
    const sha = createHash("sha256").update(lib).digest("hex");
    put("s.yaml", `${MINIMAL.replace('madori: "1.0"\n', `madori: "1.0"\nimports:\n  x: {path: libs/x.yaml, sha256: ${sha}}\n`)}`);
    expect(madori("evaluate", "s.yaml", "check.yaml").status).toBe(0);
    rmSync(join(dir, "check.yaml"));
    symlinkSync(args.includes("build") ? "m.yaml" : "s.yaml", join(dir, "link.yaml"));
    symlinkSync("apartment.yaml", join(dir, "base-link.yaml"));
    linkSync(join(dir, "s.yaml"), join(dir, "hard.yaml"));
    linkSync(join(dir, "m.yaml"), join(dir, "mhard.yaml"));
    const before = tree().sort();
    const contents = before.filter((p) => !p.endsWith("/")).map((p) => read(p));
    const r = madori(...args, out);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(new RegExp(`^error: cannot write ${out.replaceAll(".", "\\.")}: .*\n$`));
    expect(tree().sort()).toEqual(before);
    expect(before.filter((p) => !p.endsWith("/")).map((p) => read(p))).toEqual(contents);
  });

  it.each([
    ["an existing output", "keep.yaml", ["keep.yaml", "m.yaml"]],
    ["an output in a new directory", "fz/new/o.yaml", ["m.yaml"]],
  ])("leaves %s as it was when the write fails midway, a full disk say (S9)", (_name, out, left) => {
    put("m.yaml", MINIMAL);
    if (out === "keep.yaml") put("keep.yaml", "old\n");
    const r = spawnSync("bash", ["-c", `ulimit -f 4; exec "${process.execPath}" "${CLI}" evaluate m.yaml ${out}`], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(new RegExp(`^error: cannot write ${out}: .*EFBIG`));
    expect(tree().sort()).toEqual(left);
    if (out === "keep.yaml") expect(read("keep.yaml")).toBe("old\n");
  });

  it("writes through a symbolic link to its target and keeps the link", () => {
    put("m.yaml", MINIMAL);
    put("target.yaml", "old\n");
    symlinkSync("target.yaml", join(dir, "out.yaml"));
    expect(madori("evaluate", "m.yaml", "out.yaml").status).toBe(0);
    expect(read("target.yaml")).toContain("Resolved document");
    expect(tree().sort()).toEqual(["m.yaml", "out.yaml", "target.yaml"]);
  });

  it.each([
    ["--param=top=5", "write --param name=value, with a space"],
    ["-", "- is not standard input or output, and -- does not end the options"],
    ["--", "- is not standard input or output, and -- does not end the options"],
    ["-x", "a path that starts with - is written ./-x"],
  ])("explains the unknown option %s", (arg, hint) => {
    put("m.yaml", MINIMAL);
    expect(madori("evaluate", "m.yaml", arg).stderr).toContain(`unknown option ${arg} (${hint})`);
  });

  it("reads a path that starts with - when it is written ./-name (S10)", () => {
    put("-m.yaml", MINIMAL);
    expect(madori("evaluate", "./-m.yaml", "./-o.yaml").status).toBe(0);
    expectMatches(fixture("evaluate/example-minimal_1k.json"), "-o.yaml");
    const r = madori("validate", "./-m.yaml", "./-o.yaml");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("./-m.yaml: 0 errors, 0 warnings, 0 info");
    expect(madori("build", "./-m.yaml").status).toBe(0);
    expect((readPlain("build/-m.build.yaml") as { build: { source: string } }).build.source).toBe("-m.yaml");
    expect(tree().sort()).toEqual(["-m.yaml", "-o.yaml", `build/`, join("build", "-m.build.yaml")].sort());
  });

  it("rejects a path written -name and says to write ./-name", () => {
    expectUsageError(["evaluate", "-m.yaml"], "./-m.yaml");
  });
});
