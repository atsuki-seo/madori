import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import pkg from "../package.json" with { type: "json" };
import evaluateAdapter from "../scripts/adapters/evaluate.ts";
import renderAdapter from "../scripts/adapters/render.ts";
import { type Adapter, compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { DOCUMENT_FIELDS, ID, NODE_ID_TABLES, PLANE_ELEMENTS, PLANE_FIELDS, PLANE_LISTS } from "../src/core/data/lists.ts";
import { classify, expressionsIn } from "../src/core/evaluate/expressions.ts";
import { parseSource, type Source, sourceToData } from "../src/core/evaluate/load.ts";
import type { ev, evalExpr } from "../src/core/expr/eval.ts";
import type { Path } from "../src/core/expr/value.ts";
import model from "../src/core/generated/model.json" with { type: "json" };
import schemas from "../src/core/generated/schemas.json" with { type: "json" };
import { applyChanges, type Data, evaluate, type EvalResult, validate } from "../src/core/index.ts";
import { decimalString } from "../src/core/num/decimal.ts";
import { Rational } from "../src/core/num/rational.ts";

// Each evaluation the walk makes, as [path, expression] (evaluator-dedupe S2). Only the walk and its
// templates call evalExpr. The walk calls ev only for the two ends rangeEnds has just read; rules and
// parameters call it at paths that do not end in repeat.
const walked = vi.hoisted(() => ({ list: undefined as string[] | undefined, ends: [] as string[] }));
vi.mock("../src/core/expr/eval.ts", async (importOriginal) => {
  const actual = await importOriginal<{ ev: typeof ev; evalExpr: typeof evalExpr }>();
  return {
    ...actual,
    evalExpr: (...args: Parameters<typeof evalExpr>) => {
      walked.list?.push(JSON.stringify([args[2], args[0]]));
      return actual.evalExpr(...args);
    },
    ev: (...args: Parameters<typeof ev>) => {
      if (args[2].at(-1) === "repeat" && walked.ends.length > 0) walked.list?.push(JSON.stringify([args[2], walked.ends.shift()]));
      return actual.ev(...args);
    },
  };
});
vi.mock("../src/core/evaluate/expressions.ts", async (importOriginal) => {
  const actual = await importOriginal<{ rangeEnds: (range: Source) => readonly [string, string] | undefined }>();
  return {
    ...actual,
    rangeEnds: (range: Source) => {
      const ends = actual.rangeEnds(range);
      if (ends !== undefined) walked.ends.push(...ends);
      return ends;
    },
  };
});

const encoder = new TextEncoder();
const ENTRY = "doc.yaml";

function run(src: string, params?: Record<string, string>): EvalResult {
  const readFile = (p: string) => (p === ENTRY ? encoder.encode(src) : undefined);
  return evaluate(ENTRY, params === undefined ? { readFile } : { readFile, params });
}

type Plain = null | boolean | string | bigint | Plain[] | { [key: string]: Plain };

// Rationals become "n/d" strings so that expectations stay readable.
function plain(d: Data): Plain {
  if (d instanceof Rational) return `${d.num}/${d.den}`;
  if (Array.isArray(d)) return d.map(plain);
  if (d !== null && typeof d === "object") {
    return Object.fromEntries(Object.entries(d).map(([k, x]) => [k, plain(x as Data)]));
  }
  return d as Plain;
}

function ok(src: string, params?: Record<string, string>): { [key: string]: Plain } {
  const r = run(src, params);
  if (!r.ok) throw new Error(`${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return plain(r.doc) as { [key: string]: Plain };
}

function site(body: string, params?: Record<string, string>): Plain {
  return ok(`madori: "1.0"\n${body}`, params).site!;
}

function fail(src: string, params?: Record<string, string>): { code: string; path: (string | number)[] } {
  const r = run(src, params);
  if (r.ok) throw new Error(`expected an error, got ${JSON.stringify(plain(r.doc), (_k, v) => (typeof v === "bigint" ? `${v}n` : v))}`);
  return { code: r.error.code, path: [...r.error.path] };
}

const doc = (body: string) => `madori: "1.0"\n${body}`;

function fixtureSource(id: string): string {
  const { input } = JSON.parse(readFileSync(join("conformance/fixtures", `${id}.json`), "utf8")) as {
    input: { entry: string; files: Record<string, string>; params: Record<string, string> };
  };
  if (Object.keys(input.files).length !== 1 || Object.keys(input.params).length !== 0) {
    throw new Error(`${id} is not one file without --param values`);
  }
  return input.files[input.entry]!;
}

describe("YAML 1.2 (S1)", () => {
  it("reads yes, no, on, off, y, n as strings", () => {
    const out = ok(doc("params: {p: yes}\nsite: {v: =p, a: on, b: off, c: no, d: y, e: n}"));
    expect(out.site).toEqual({ v: "yes", a: "on", b: "off", c: "no", d: "y", e: "n" });
    expect((out.provenance as { params: Plain }).params).toEqual({ p: "yes" });
    const yes = ok(fixtureSource("evaluate/case-evaluate-yaml11_yes"));
    expect(yes.site).toEqual({ v: "yes" });
    expect((yes.provenance as { params: Plain }).params).toEqual({ p: "yes" });
    expect(ok(fixtureSource("evaluate/case-evaluate-yaml11_on")).site).toEqual({ v: "on", w: "off", x: "y" });
  });

  it("reads 1e3 as the number 1000", () => {
    const out = ok(doc("params: {p: 1e3}\nsite: {v: 1e3, w: =p, x: =p + 1}"));
    expect(out.site).toEqual({ v: 1000n, w: 1000n, x: 1001n });
    expect(ok(fixtureSource("evaluate/case-evaluate-yaml11_exponent")).site).toEqual({ v: 1000n, w: 1000n });
  });

  it("reads 010 as 10 and 0o10 as 8", () => {
    expect(ok(fixtureSource("evaluate/case-evaluate-yaml11_octal")).site).toEqual({ v: 10n, w: 8n });
  });

  it("reads an unquoted date as a string", () => {
    expect(ok(fixtureSource("evaluate/case-evaluate-yaml11_date_value")).site).toEqual({ v: "2026-12-14" });
    // as_of is the string "2026-12-14", seven years after 2019-12.
    expect(ok(fixtureSource("evaluate/case-evaluate-yaml11_date_param")).site).toEqual({ v: 7n });
  });

  it("reads an unquoted yes key as a string key", () => {
    expect(ok(fixtureSource("evaluate/case-evaluate-yaml11_key_yes")).site).toEqual({ yes: 1n });
  });

  it("reads decimals exactly and integers above 2^53 without rounding", () => {
    expect(site("site: {v: 0.1, w: 9007199254740993, x: 1.0}")).toEqual({ v: "1/10", w: 9007199254740993n, x: 1n });
  });
});

// The expected rationals are written from the decimal text: 12345678901234567890.5 is
// 123456789012345678905/10, 0.30000000000000001 is 30000000000000001/10^17, and 12345678901234567.89 is
// 1234567890123456789/100. A double holds none of them.
describe("exact decimals (exact-literals S1, S5, S6, S8, S11-S13)", () => {
  const LONG = "12345678901234567890.5";
  const LONG_Q = "24691357802469135781/2";
  const POINT_THREE = "0.30000000000000001";
  const POINT_THREE_Q = "30000000000000001/100000000000000000";
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const reader = (all: Record<string, string>) => (p: string) => (Object.hasOwn(all, p) ? encoder.encode(all[p]!) : undefined);
  const settled = (r: EvalResult) => {
    if (!r.ok) throw new Error(`${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
    return plain(r.doc) as { [key: string]: Plain };
  };
  type Levels = { buildings: { unit_types: { levels: { [key: string]: Plain }[] }[] }[] };
  const firstLevel = (d: Plain) => (d as unknown as Levels).buildings[0]!.unit_types[0]!.levels[0]!;
  const level = (body: string) => doc(`buildings:\n  - id: b\n    unit_types:\n      - id: t\n        levels:\n          - id: l\n${body}`);

  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "madori-exact-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const madori = (...args: string[]) => {
    const r = spawnSync(process.execPath, [resolve("src/cli/madori.mjs"), ...args], { cwd: dir, encoding: "utf8" });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const put = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const read = (name: string) => readFileSync(join(dir, name), "utf8");

  it("reads decimals that a double cannot hold from their text", () => {
    expect(ok(fixtureSource("evaluate/case-evaluate-decimal_beyond_double")).site).toEqual({
      v: LONG_Q,
      w: POINT_THREE_Q,
      x: "1234567890123456789/100",
    });
    expect(site(`params: {a: ${LONG}}\nsite: {v: =a, w: =a * 2, y: [${POINT_THREE}]}`)).toEqual({
      v: LONG_Q,
      w: 24691357802469135781n,
      y: [POINT_THREE_Q],
    });
  });

  it("gives a number in YAML the value of the same text in an expression (S11)", () => {
    const body = `site: {v: '=p == ${POINT_THREE}', w: '=p == 0.3', x: '=p - ${POINT_THREE}'}`;
    expect(site(`params: {p: ${POINT_THREE}}\n${body}`)).toEqual({ v: true, w: false, x: 0n });
    expect(site(`params: {p: 0}\n${body}`, { p: POINT_THREE })).toEqual({ v: true, w: false, x: 0n });
  });

  it("reads a decimal in a --param value from its text (S5)", () => {
    const out = ok(doc("params: {p: 0}\nsite: {v: =p}"), { p: LONG });
    expect(out.site).toEqual({ v: LONG_Q });
    expect((out.provenance as { params: Plain }).params).toEqual({ p: LONG_Q });
  });

  it("reads choices from their text, so a value a double would round onto a choice is not one (S5, S12)", () => {
    const choices = doc(`params: {p: {choices: [${POINT_THREE}, 0.2], value: ${POINT_THREE}}}\nsite: {v: =p}`);
    expect(ok(choices).site).toEqual({ v: POINT_THREE_Q });
    expect(fail(choices, { p: "0.3" })).toEqual({ code: "EVL-14", path: ["params", "p"] });
    const tenth = doc("params: {p: {choices: [0.1, 0.2], value: 0.1}}\nsite: {v: =p}");
    expect(ok(tenth, { p: "0.2" }).site).toEqual({ v: "1/5" });
    expect(fail(tenth, { p: "0.10000000000000001" })).toEqual({ code: "EVL-14", path: ["params", "p"] });
  });

  it("reads a decimal in ext from its text (S5)", () => {
    expect(site(`site: {ext: {com.acme: {v: ${LONG}, w: [${POINT_THREE}]}}}`)).toEqual({ ext: { "com.acme": { v: LONG_Q, w: [POINT_THREE_Q] } } });
  });

  it("reads a decimal in a library from its text (S5)", () => {
    const lib = `madori_library: "1.0"\ncomponents:\n  c: {nodes: {p: [${POINT_THREE}, ${LONG}]}}\n`;
    const entry = `${level("            include: [{component: lx.c, as: k}]\n")}imports:\n  lx: {path: l.yaml, sha256: "${sha(lib)}"}\n`;
    const out = settled(evaluate("doc.yaml", { readFile: reader({ "doc.yaml": entry, "l.yaml": lib }) }));
    expect(firstLevel(out).nodes).toEqual({ k_p: [POINT_THREE_Q, LONG_Q] });
  });

  it("reads a decimal in a change document and in its base from the text (S5)", () => {
    const id = "changes/case-changes-set_decimal_beyond_double";
    const files = (parseFixture(id, readFileSync(`conformance/fixtures/${id}.json`, "utf8")).input as { files: Record<string, string> }).files;
    const room = (d: Plain) => (firstLevel(d).spaces as { [key: string]: Plain }[])[0]!;
    expect(room(settled(applyChanges("case.changes.yaml", { readFile: reader(files) }))).ext).toEqual({ "com.acme": { v: POINT_THREE_Q } });

    // The base's own decimal: the room's ext comes through a change of its name untouched.
    const apartment = files["apartment.yaml"]!;
    const base = apartment.replace(/(\n *- \{id: room, [^\n]*?)\}\n/, `$1, ext: {com.acme: {w: ${LONG}}}}\n`);
    expect(base).not.toBe(apartment);
    const changes = `madori_changes: "1.0"\nbase: {path: apartment.yaml, sha256: "${sha(base)}"}\nchanges:\n  - {op: set, target: type_1k/room, path: name, value: R}\n`;
    const changed = room(settled(applyChanges("c.yaml", { readFile: reader({ "apartment.yaml": base, "c.yaml": changes }) })));
    expect([changed.name, changed.ext]).toEqual(["R", { "com.acme": { w: LONG_Q } }]);
  });

  // 2^53 is within the magnitude limit and 2^53 + 1/2 is past it; a double holds only the first, so a
  // reader that went through one would let the second pass.
  it("validate and build read a decimal from its text (S5)", () => {
    const minimal = readFileSync("spec/examples/minimal_1k.yaml", "utf8");
    const withDeposit = (months: string) => minimal.replace("deposit: {months: 1}", `deposit: {months: ${months}}`);
    expect(withDeposit("x")).not.toBe(minimal);
    put("at.yaml", withDeposit("9007199254740992"));
    put("past.yaml", withDeposit("9007199254740992.5"));
    expect(madori("validate", "at.yaml").status).toBe(0);
    const validated = madori("validate", "past.yaml");
    expect([validated.status, validated.out]).toEqual([1, expect.stringContaining("SCH-01")]);
    expect(validated.out).toContain("/listing/rent/deposit/months");
    expect(madori("build", "at.yaml", "at.build.yaml").status).toBe(0);
    const built = madori("build", "past.yaml", "past.build.yaml");
    expect([built.status, built.out]).toEqual([1, expect.stringContaining("SCH-01")]);
  });

  // An integer field holding 400.0000000000000001 is not an integer, and an include's at must be whole
  // millimetres (S88 of plans/ts-conformant-impl.md); a double would round both onto integers.
  it("rejects decimals that only a double rounds onto integers, and accepts integer-valued ones (S8, S12)", () => {
    const apartment = readFileSync("spec/examples/apartment.yaml", "utf8");
    const fold = (offset: string, at: string) =>
      apartment.replace("kind: folding_door, offset_mm: 400,", `kind: folding_door, offset_mm: ${offset},`).replace("at: [1820, 1820]}", `at: [${at}, 1820]}`);
    expect(fold("1", "1")).not.toContain("offset_mm: 400, width_mm: 800");
    put("whole.yaml", fold("400.0", "1820.0"));
    expect(madori("validate", "whole.yaml")).toEqual({ status: 0, out: "whole.yaml: 0 errors, 0 warnings, 0 info\n" });
    put("near.yaml", fold("400.0000000000000001", "1820"));
    const near = madori("validate", "near.yaml");
    expect([near.status, near.out]).toEqual([1, expect.stringContaining("SCH-01")]);
    expect(near.out).toContain("offset_mm");

    const lib = "components:\n  c: {nodes: {p: [0, 0]}}\n";
    const include = (at: string, rotation: string) =>
      `${lib}${level(`            include: [{component: c, as: k, at: [${at}, 0], rotation_deg: ${rotation}}]\n`).slice(doc("").length)}`;
    expect(firstLevel(ok(doc(include("100.0", "90.0")))).nodes).toEqual({ k_p: [100n, 0n] });
    expect(fail(doc(include("100.00000000000000001", "90")))).toMatchObject({ code: "EVL-03" });
  });

  it("reads exponents beyond a double's range exactly (S13)", () => {
    expect(site("site: {ext: {com.acme: {v: 1e400, w: 1e-400, x: 2.5e-324}}}")).toEqual({
      ext: { "com.acme": { v: 10n ** 400n, w: `1/${10n ** 400n}`, x: `1/${4n * 10n ** 323n}` } },
    });
    put("big.yaml", doc("site: {ext: {com.acme: {v: 1e400}}}\n"));
    expect(madori("evaluate", "big.yaml", "big.out.yaml").status).toBe(0);
    expect(read("big.out.yaml")).toContain(`com.acme:\n      v: 1${"0".repeat(400)}\n`);
    const minimal = readFileSync("spec/examples/minimal_1k.yaml", "utf8");
    put("huge.yaml", minimal.replace("deposit: {months: 1}", "deposit: {months: 1e400}"));
    const huge = madori("validate", "huge.yaml");
    expect([huge.status, huge.out]).toEqual([1, expect.stringContaining("SCH-01")]);
    expect(fail(doc("site: {v: .inf}"))).toEqual({ code: "EVL-12", path: ["site", "v"] });
    expect(fail(doc("site: {v: [-.inf, .nan]}"))).toEqual({ code: "EVL-12", path: ["site", "v", 0] });
  });

  it("rejects a number written as a key with EVL-12, naming it as written", () => {
    for (const key of ["1.5", POINT_THREE, "1e100000000", "0x1F"]) {
      const r = run(doc(`site: {${key}: a}`));
      expect(r.ok ? undefined : [r.error.code, r.error.path, r.error.message], key).toEqual(["EVL-12", ["site"], `key ${key} is not a string`]);
    }
  });

  // The campaign's reproduction (rt/cottage_bigarea.yaml) is spec/examples/cottage.yaml with the area
  // below; the small document holds the same expression.
  it.each([
    ["the cottage example with a large area", readFileSync("spec/examples/cottage.yaml", "utf8").replace("registered_area_m2: 210.5", 'registered_area_m2: "=1234567890123456789/100"')],
    ["a site alone", doc('site: {registered_area_m2: "=1234567890123456789/100"}\n')],
  ])("evaluates its own output to the same document, %s (S6, SPEC 6.4)", (_name, source) => {
    expect(source).toContain('registered_area_m2: "=1234567890123456789/100"');
    put("rt.yaml", source);
    expect(madori("evaluate", "rt.yaml", "once.yaml").status).toBe(0);
    expect(madori("evaluate", "once.yaml", "twice.yaml").status).toBe(0);
    const body = (name: string) => {
      const text = read(name);
      expect(text).toContain("registered_area_m2: 12345678901234567.89\n");
      const d = parse(text, { version: "1.2", intAsBigInt: true }) as { provenance: { source_sha256: string } };
      d.provenance.source_sha256 = "";
      return d;
    };
    expect(body("twice.yaml")).toEqual(body("once.yaml"));
  });

  it("writes an integer-valued decimal as an integer (S8)", () => {
    expect(site("site: {v: 12.0, w: 1e3, x: -0.0, y: 1.20e1}")).toEqual({ v: 12n, w: 1000n, x: 0n, y: 12n });
    put("whole.yaml", doc("site: {v: 12.0, w: 1.50, x: 1e3, y: [-0.0]}\n"));
    expect(madori("evaluate", "whole.yaml", "whole.out.yaml").status).toBe(0);
    expect(read("whole.out.yaml")).toContain('site:\n  v: 12\n  w: 1.5\n  x: 1000\n  "y": [0]\n');
  });
});

describe("keys that are not strings (S3)", () => {
  it("rejects a numeric key with EVL-12 at its table", () => {
    expect(fail(doc("site: {1: a}"))).toEqual({ code: "EVL-12", path: ["site"] });
  });

  it("rejects a boolean key", () => {
    expect(fail(doc("site: {xs: [{true: 1}]}"))).toEqual({ code: "EVL-12", path: ["site", "xs", 0] });
  });

  it("rejects a key that is not a string inside ext", () => {
    expect(fail(doc("site: {ext: {acme: {1: a}}}"))).toEqual({ code: "EVL-12", path: ["site", "ext", "acme"] });
  });

  it("rejects a parameter name that is not a string", () => {
    expect(fail(doc("params: {1: a}"))).toEqual({ code: "EVL-12", path: ["params"] });
  });
});

describe("no anchors, aliases, or tags (SPEC 3.1)", () => {
  it.each([
    ["an anchor with its alias", fixtureSource("evaluate/case-evaluate-yaml_anchor_alias")],
    ["an anchor on a scalar with its alias", doc("site: {a: &x 1, b: *x}")],
    ["an anchor without an alias", doc("site: {a: &x 1}")],
    ["an anchor on a table", doc("site: &s {a: 1}")],
    ["an anchor on a key", doc("site: {&k a: 1}")],
    ["an unknown tag", doc("site: {a: !foo 1}")],
    ["a core tag", fixtureSource("evaluate/case-evaluate-yaml_core_tag")],
    ["the non-specific tag", doc("site: {a: ! 1}")],
    ["a set", doc("site: {a: !!set {x}}")],
    ["binary data", doc("site: {a: !!binary aGk=}")],
    ["a tag on the document", '--- !foo\nmadori: "1.0"'],
  ])("rejects %s with EVL-12", (_name, src) => {
    expect(fail(src)).toEqual({ code: "EVL-12", path: [] });
  });

  it("rejects them in a --param value", () => {
    expect(fail(doc("params: {p: 1}"), { p: "!foo 2" })).toEqual({ code: "EVL-12", path: ["params", "p"] });
  });

  it("reads &, *, and ! inside quoted strings as text", () => {
    expect(site("site: {a: '&x', b: \"*x\", c: '!foo 1'}")).toEqual({ a: "&x", b: "*x", c: "!foo 1" });
  });
});

describe("the document version (SPEC 11)", () => {
  it.each([
    ["2.0", fixtureSource("evaluate/case-evaluate-version_major_2")],
    ["10.1", 'madori: "10.1"\nsite: {}'],
    ["0.9", 'madori: "0.9"\nsite: {}'],
  ])('rejects madori: "%s", a major version it does not know (EVL-12)', (_v, src) => {
    expect(fail(src)).toEqual({ code: "EVL-12", path: ["madori"] });
  });

  it.each(["1.0", "1.1", "1"])('reads madori: "%s"', (v) => {
    expect(ok(`madori: "${v}"\nsite: {}`).madori).toBe(v);
  });

  it("leaves a missing or non-string version to validation", () => {
    expect(ok("site: {}").madori).toBeUndefined();
    expect(ok("madori: 2.0\nsite: {}").madori).toBe(2n);
  });
});

describe("top-level keys (S4)", () => {
  it("accepts the nine keys", () => {
    const out = ok(
      doc("listing: {}\nsite: {}\nbuildings: []\nparams: {}\ncomponents: {}\nimports: {}\nrules: []\nprovenance: {}"),
    );
    expect(Object.keys(out)).toEqual(["madori", "listing", "site", "buildings", "provenance"]);
  });

  it.each(["macros", "parameters", "ext", "units"])("rejects %s", (key) => {
    expect(fail(doc(`${key}: {}`))).toEqual({ code: "EVL-12", path: [key] });
  });

  it("rejects a document that is not a table", () => {
    expect(fail("- 1")).toEqual({ code: "EVL-12", path: [] });
    expect(fail("")).toEqual({ code: "EVL-12", path: [] });
  });
});

describe("reserved words (S5)", () => {
  it.each([
    ["repeat", "site: {repeat: {i: '1..2'}}", ["site", "repeat"]],
    ["when", "site: {when: =true}", ["site", "when"]],
    ["params", "site: {params: {a: 1}}", ["site", "params"]],
    ["components", "site: {components: {}}", ["site", "components"]],
    ["imports", "site: {imports: {}}", ["site", "imports"]],
    ["rules", "site: {rules: []}", ["site", "rules"]],
    ["include outside a level", "site: {include: []}", ["site", "include"]],
    ["repeat inside an element's table", "site: {xs: [{v: {repeat: {i: '1..2'}}}]}", ["site", "xs", 0, "v", "repeat"]],
  ])("%s is EVL-12", (_name, body, path) => {
    expect(fail(doc(body))).toEqual({ code: "EVL-12", path });
  });

  it("include inside an edge of a level is EVL-12", () => {
    const src = doc("buildings: [{id: b, unit_types: [{id: t, levels: [{id: l, edges: [{id: e, include: []}]}]}]}]");
    expect(fail(src)).toEqual({
      code: "EVL-12",
      path: ["buildings", 0, "unit_types", 0, "levels", 0, "edges", 0, "include"],
    });
  });

  it("repeat and when are allowed on array elements", () => {
    expect(site("site: {xs: [{repeat: {i: '1..2'}, when: '=i > 1', v: =i}]}")).toEqual({ xs: [{ v: 2n }] });
  });
});

describe("ext (S6)", () => {
  it("is copied without evaluation", () => {
    const ext = "{f: =1+1, t: '{x}', r: [{repeat: {i: '1..3'}, v: =i}], c: {cases: [{else: 1}]}, d: 1.5, params: {}}";
    expect(site(`site: {ext: ${ext}}`)).toEqual({
      ext: { f: "=1+1", t: "{x}", r: [{ repeat: { i: "1..3" }, v: "=i" }], c: { cases: [{ else: 1n }] }, d: "3/2", params: {} },
    });
  });
});

describe("text fields (S16)", () => {
  it.each(model.text_fields)("%s with = stays a string", (field) => {
    expect(site(`params: {n: 3}\nsite: {${field}: '=n+1'}`)).toEqual({ [field]: "=n+1" });
  });

  it("are still templates", () => {
    expect(site("params: {n: 3}\nsite: {remarks: 'n={n}', name: '{n+1}F'}")).toEqual({ remarks: "n=3", name: "4F" });
  });

  it("other fields with = are expressions", () => {
    expect(site("params: {n: 3}\nsite: {kind: '=n+1'}")).toEqual({ kind: 4n });
  });
});

describe("templates (S17, S18, S86)", () => {
  const t = (template: string, params = "{n: 5, s: ab, d: =1/2, b: =true}") =>
    run(doc(`params: ${params}\nsite: {v: '${template}'}`));
  const value = (template: string, params?: string) => {
    const r = t(template, params);
    return r.ok ? (plain(r.doc) as { site: { v: Plain } }).site.v : r.error.code;
  };

  it("replaces integers and strings", () => {
    expect(value("u{n}-{s}")).toBe("u5-ab");
    expect(value("{n * 2}{n - 6}")).toBe("10-1");
  });

  it("rejects other values with EVL-03", () => {
    expect(value("{d}")).toBe("EVL-03");
    expect(value("{b}")).toBe("EVL-03");
    expect(value("{s:02}")).toBe("EVL-03");
  });

  it("formats with 0?[0-9]+ only", () => {
    expect(value("{n:02}")).toBe("05");
    expect(value("{n:x}")).toBe("EVL-07");
    expect(value("{n:}")).toBe("EVL-07");
    expect(value("{n:-2}")).toBe("EVL-07");
    expect(value("{n:2.0}")).toBe("EVL-07");
  });

  it("treats {{ and }} as braces and rejects unmatched ones", () => {
    expect(value("{{n}}={n}")).toBe("{n}=5");
    expect(value("{n")).toBe("EVL-07");
    expect(value("n}")).toBe("EVL-07");
  });

  it.each([
    ["5", "3", "  5"],
    ["-3", "3", " -3"],
    ["1234", "3", "1234"],
    ["5", "03", "005"],
    ["-3", "03", "-03"],
    ["1234", "03", "1234"],
    ["7", "0", "7"],
    ["7", "007", "0000007"],
  ])("formats %s with {n:%s} as '%s'", (n, format, expected) => {
    expect(value(`{n:${format}}`, `{n: ${n}}`)).toBe(expected);
  });
});

describe("node table keys (S19)", () => {
  const level = (body: string) =>
    doc(`params: {i: 3}\nbuildings: [{id: b, unit_types: [{id: t, levels: [{id: l, ${body}}]}]}]`);
  const levelOut = (body: string) =>
    (ok(level(body)) as { buildings: { unit_types: { levels: Plain[] }[] }[] }).buildings[0]!.unit_types[0]!.levels[0];

  it("evaluates keys of node and height tables as templates", () => {
    expect(levelOut("nodes: {'p{i}': [0, 0], 'q{i+1}': [=i*10, 0]}, spaces: [{id: s, ceiling: {heights: {'p{i}': 2400}}}]")).toEqual({
      id: "l",
      nodes: { p3: [0n, 0n], q4: [30n, 0n] },
      spaces: [{ id: "s", ceiling: { heights: { p3: 2400n } } }],
    });
  });

  it("leaves keys of other tables alone", () => {
    expect(site("params: {i: 3}\nsite: {'k{i}': 1}")).toEqual({ "k{i}": 1n });
  });
});

describe("one replacement (S20)", () => {
  it("does not evaluate = or braces that a template inserts", () => {
    expect(site(`params: {s: '="=1"', b: '="{s}"'}\nsite: {v: "{s}", w: "x{s}", x: =s, y: "{b}"}`)).toEqual({
      v: "=1",
      w: "x=1",
      x: "=1",
      y: "{s}",
    });
  });
});

describe("parameters (S21-S24, S91)", () => {
  it("are evaluated in dependency order (S21)", () => {
    expect(site("params: {c: =b + 1, b: =a * 2, a: 1}\nsite: {v: =c}")).toEqual({ v: 3n });
  });

  it("reject cycles with EVL-04 (S21)", () => {
    expect(fail(doc("params: {a: =a + 1}"))).toEqual({ code: "EVL-04", path: ["params", "a"] });
    expect(fail(doc("params: {b: =a, a: =b}"))).toEqual({ code: "EVL-04", path: ["params", "a"] });
  });

  it("check choices after overriding (S22)", () => {
    const src = doc("params: {k: {choices: [ih, gas], value: ih}}\nsite: {v: =k}");
    expect(ok(src, { k: "gas" }).site).toEqual({ v: "gas" });
    expect(fail(src, { k: "oil" })).toEqual({ code: "EVL-14", path: ["params", "k"] });
    expect(fail(doc("params: {k: {choices: [ih, gas], value: oil}}"))).toEqual({ code: "EVL-14", path: ["params", "k"] });
    expect(fail(doc("params: {n: {choices: [1, 2], value: =1 + 2}}"))).toEqual({ code: "EVL-14", path: ["params", "n"] });
  });

  it("read overrides as YAML 1.2", () => {
    const src = doc("params: {n: 10, s: a}\nsite: {n: =n, s: =s}");
    expect(ok(src, { n: "8", s: "yes" }).site).toEqual({ n: 8n, s: "yes" });
    expect((ok(src, { n: "'8'" }).site as { n: Plain }).n).toBe("8");
  });

  it("override only parameters in the document (S23)", () => {
    expect(fail(doc("params: {a: 1}"), { z: "1" })).toEqual({ code: "EVL-02", path: ["params", "z"] });
  });

  it.each(["unit", "building", "Width", "1a"])("reject the name %s (S24)", (name) => {
    expect(fail(doc(`params: {${name}: 1}`))).toEqual({ code: "EVL-12", path: ["params", name] });
  });

  it("report the first error in name order, syntax errors first (S91)", () => {
    expect(fail(doc("params: {b: =zz, a: =1/0}"))).toEqual({ code: "EVL-03", path: ["params", "a"] });
    expect(fail(doc("params: {b: =zz, a: =1/0, c: =1 +}"))).toEqual({ code: "EVL-01", path: ["params", "c"] });
  });
});

describe("repeat (S24, S25)", () => {
  it("expands earlier variables as outer loops", () => {
    expect(site("site: {xs: [{repeat: [{i: '1..3'}, {j: 'i..3'}], v: '{i}{j}'}]}")).toEqual({
      xs: ["11", "12", "13", "22", "23", "33"].map((v) => ({ v })),
    });
  });

  it("gives zero items when the start is greater than the end", () => {
    expect(site("site: {xs: [{v: 0}, {repeat: {i: '3..2'}, v: =i}, {v: 9}]}")).toEqual({ xs: [{ v: 0n }, { v: 9n }] });
  });

  it("takes a list of values in order", () => {
    expect(site("params: {k: 5}\nsite: {xs: [{repeat: {i: [3, 1, =k, a]}, v: =i}]}")).toEqual({
      xs: [{ v: 3n }, { v: 1n }, { v: 5n }, { v: "a" }],
    });
  });

  it("allows spaces and expressions at both ends", () => {
    expect(site("params: {n: 2}\nsite: {xs: [{repeat: {i: ' n - 1 .. n * 2 '}, v: =i}]}")).toEqual({
      xs: [1n, 2n, 3n, 4n].map((v) => ({ v })),
    });
  });

  it("rejects two variables in one entry and reserved variable names", () => {
    expect(fail(doc("site: {xs: [{repeat: {i: '1..2', j: '1..2'}}]}"))).toEqual({ code: "EVL-12", path: ["site", "xs", 0, "repeat"] });
    expect(fail(doc("site: {xs: [{repeat: {unit: '1..2'}}]}"))).toEqual({ code: "EVL-12", path: ["site", "xs", 0, "repeat"] });
  });
});

describe("the expansion limit (S26)", () => {
  const limitError = (path: (string | number)[]) => ({ code: "EVL-06", path });

  it("allows exactly 100,000 elements from one repeat", () => {
    expect((site("site: {xs: [{repeat: {i: '1..100000'}}]}") as { xs: Plain[] }).xs).toHaveLength(100_000);
  });

  it("rejects 100,001 elements from one repeat", () => {
    expect(fail(doc("site: {xs: [{repeat: {i: '1..100001'}}]}"))).toEqual(limitError(["site", "xs", 0, "repeat"]));
  });

  it("counts across the whole document", () => {
    expect(fail(doc("site: {xs: [{repeat: {i: '1..50000'}}], ys: [{repeat: {i: '1..50001'}}]}"))).toEqual(
      limitError(["site", "ys"]),
    );
    expect(fail(doc("site: {a: {xs: [{repeat: {i: '1..99999'}}]}, b: [{when: =true}, {when: =true}]}"))).toEqual(
      limitError(["site", "b"]),
    );
  });

  it("counts elements after when", () => {
    // 100,001 values of i, of which when keeps one.
    expect(ok(fixtureSource("evaluate/case-evaluate-repeat_limit_over_filtered")).site).toEqual({ xs: [{ v: 1n }] });
    // 400 x 251 combinations of i and j, of which when keeps one.
    expect(ok(fixtureSource("evaluate/case-evaluate-repeat_limit_nested_over")).site).toEqual({ xs: [{}] });
  });

  it("evaluates when before the count passes the limit", () => {
    expect(fail(doc("site: {xs: [{repeat: {i: '1..200000'}, when: '=i + j != 4'}]}"))).toEqual({
      code: "EVL-02",
      path: ["site", "xs", 0, "when"],
    });
    // The seventh equipment item repeats i over 1..200000 with when: =i + j != 4, and j is undefined.
    expect(fail(fixtureSource("evaluate/test_eval-0011"))).toEqual({
      code: "EVL-02",
      path: ["buildings", 0, "unit_types", 0, "levels", 0, "equipment", 6, "when"],
    });
  });

  it.each([
    ["1..x", "{x: abc}"],
    ["1..2.5", "{}"],
    ["1-3", "{}"],
    ["5", "{}"],
  ])("rejects the range %s", (range, params) => {
    expect(fail(doc(`params: ${params}\nsite: {xs: [{repeat: {i: '${range}'}}]}`))).toEqual(
      limitError(["site", "xs", 0, "repeat"]),
    );
  });
});

describe("when (S27)", () => {
  it("drops elements whose condition is false", () => {
    expect(site("site: {xs: [{when: =false, v: 1}, {when: =true, v: 2}, {when: true, v: 3}]}")).toEqual({
      xs: [{ v: 2n }, { v: 3n }],
    });
  });

  it("rejects a condition that is not a boolean with EVL-03", () => {
    expect(fail(doc("site: {xs: [{when: =1, v: 1}]}"))).toEqual({ code: "EVL-03", path: ["site", "xs", 0, "when"] });
  });
});

describe("cases (S28, S89)", () => {
  it("takes the first true branch", () => {
    expect(site("params: {n: 4}\nsite: {v: {cases: [{when: =n > 1, then: a}, {when: =n > 2, then: b}, {else: c}]}}")).toEqual({ v: "a" });
    expect(site("params: {n: 0}\nsite: {v: {cases: [{when: =n > 1, then: a}, {else: =n + 7}]}}")).toEqual({ v: 7n });
  });

  it("needs a last else (EVL-05)", () => {
    expect(fail(doc("site: {v: {cases: [{when: =true, then: 1}]}}"))).toEqual({ code: "EVL-05", path: ["site", "v"] });
    expect(fail(doc("site: {v: {cases: [{else: 1}, {when: =true, then: 2}, {else: 3}]}}"))).toEqual({ code: "EVL-05", path: ["site", "v"] });
    expect(fail(doc("site: {v: {cases: [{when: =true}, {else: 3}]}}"))).toEqual({ code: "EVL-05", path: ["site", "v", "cases", 0] });
  });

  it("rejects a condition that is not a boolean with EVL-03", () => {
    expect(fail(doc("site: {v: {cases: [{when: =1, then: 2}, {else: 3}]}}"))).toEqual({
      code: "EVL-03",
      path: ["site", "v", "cases", 0, "when"],
    });
  });

  it("rejects other keys next to cases with EVL-12 (S89)", () => {
    expect(fail(doc("site: {v: {cases: [{else: 1}], x: 1}}"))).toEqual({ code: "EVL-12", path: ["site", "v"] });
  });
});

describe("the array form of nodes (S29)", () => {
  const level = (nodes: string) =>
    doc(`buildings: [{id: b, unit_types: [{id: t, levels: [{id: lv, nodes: ${nodes}}]}]}]`);
  const nodesPath = ["buildings", 0, "unit_types", 0, "levels", 0, "nodes"];

  it("becomes a table", () => {
    const out = ok(level("[{id: a, at: [0, 0]}, {repeat: {i: '1..3'}, id: 'p{i}', at: [=i*910, 0]}]")) as {
      buildings: { unit_types: { levels: { nodes: Plain }[] }[] }[];
    };
    expect(out.buildings[0]!.unit_types[0]!.levels[0]!.nodes).toEqual({
      a: [0n, 0n],
      p1: [910n, 0n],
      p2: [1820n, 0n],
      p3: [2730n, 0n],
    });
  });

  it("rejects a duplicate id with EVL-17", () => {
    expect(fail(level("[{id: a, at: [0, 0]}, {id: a, at: [1, 0]}]"))).toEqual({ code: "EVL-17", path: nodesPath });
  });

  it("rejects items other than {id, at} with EVL-12", () => {
    expect(fail(level("[{id: a, at: [0, 0], z: 1}]"))).toEqual({ code: "EVL-12", path: nodesPath });
    expect(fail(level("[{id: a}]"))).toEqual({ code: "EVL-12", path: nodesPath });
  });
});

describe("repeat variable scope (S83)", () => {
  it("prefers the inner variable with the same name", () => {
    expect(site("site: {xs: [{repeat: {i: '1..2'}, o: =i, ys: [{repeat: {i: '5..6'}, n: =i}]}]}")).toEqual({
      xs: [1n, 2n].map((o) => ({ o, ys: [{ n: 5n }, { n: 6n }] })),
    });
  });

  it("is not visible outside its element", () => {
    expect(fail(doc("site: {xs: [{repeat: {i: '1..2'}, v: =i}], y: =i}"))).toEqual({ code: "EVL-02", path: ["site", "y"] });
  });

  it("shadows a parameter inside its element only", () => {
    expect(site("params: {i: 100}\nsite: {xs: [{repeat: {i: '1..2'}, v: =i}], y: =i}")).toEqual({
      xs: [{ v: 1n }, { v: 2n }],
      y: 100n,
    });
  });
});

describe("provenance (S43)", () => {
  it("records the evaluator, the source hash, and final parameter values", () => {
    const src = doc("params: {a: =1/2, k: {choices: [x, y], value: x}, xs: [1, 2.5, a], n: 2}\nprovenance: {source_sha256: '0'}\nsite: {v: =a}");
    const out = ok(src, { k: "y" });
    expect(out.provenance).toEqual({
      evaluator: { name: "madori-ts-evaluator", version: pkg.version },
      source_sha256: createHash("sha256").update(src).digest("hex"),
      params: { a: "1/2", k: "y", xs: [1n, "5/2", "a"], n: 2n },
    });
    expect(Object.keys(out).at(-1)).toBe("provenance");
  });

  it("rejects a parameter whose final value cannot be written (EVL-03)", () => {
    expect(fail(doc("params: {a: =1/3}"))).toEqual({ code: "EVL-03", path: ["params", "a"] });
  });
});

describe("error paths (S92)", () => {
  it("point at the first failing value in document order", () => {
    expect(fail(doc("site: {b: =1/0, a: =zz}\nbuildings: [{id: =1 +}]"))).toEqual({ code: "EVL-03", path: ["site", "b"] });
    expect(fail(doc("site: {xs: [{v: 1}, {repeat: {i: '1..2'}, v: '{i:x}'}]}"))).toEqual({ code: "EVL-07", path: ["site", "xs", 1, "v"] });
  });
});

describe("identity (S44)", () => {
  const examples = "spec/examples";
  const resolved = [
    ...readdirSync(examples).filter((f) => f.endsWith(".yaml") && !f.endsWith(".src.yaml") && !f.endsWith(".changes.yaml")),
    ...readdirSync(join(examples, "build"))
      .filter((f) => f.endsWith(".resolved.yaml"))
      .map((f) => `build/${f}`),
  ].sort();

  const withoutProvenance = (d: Data) => {
    const { provenance: _p, ...rest } = plain(d) as { [key: string]: Plain };
    return rest;
  };

  const evaluateFile = (bytes: Uint8Array) => {
    const r = evaluate("x.yaml", { readFile: (p) => (p === "x.yaml" ? bytes : undefined) });
    if (!r.ok) throw new Error(`${r.error.code} ${r.error.path.join("/")}: ${r.error.message}`);
    return r.doc;
  };

  it("covers the resolved examples", () => expect(resolved.length).toBeGreaterThanOrEqual(7));

  it.each(resolved)("evaluating %s gives the same document except provenance", (file) => {
    const bytes = readFileSync(join(examples, file));
    const input = sourceToData(parseSource(bytes, []), []);
    const once = evaluateFile(bytes);
    expect(withoutProvenance(once)).toEqual(withoutProvenance(input));
    const again = evaluateFile(encoder.encode(toYaml(once)));
    expect(withoutProvenance(again)).toEqual(withoutProvenance(once));
  });
});

// JSON is YAML 1.2; numbers are written as exact decimal text.
function toYaml(d: Data): string {
  const MARK = "\u0000num:";
  const text = JSON.stringify(d, (_k, v: unknown) => {
    if (typeof v === "bigint") return `${MARK}${v}`;
    if (v instanceof Rational) return `${MARK}${decimalString(v)}`;
    return v;
  });
  return text.replace(/"\\u0000num:([^"]*)"/g, "$1");
}

function fixtureFiles(kind: string): string[] {
  return readdirSync(join("conformance/fixtures", kind))
    .filter((f) => f.endsWith(".json"))
    .sort();
}

const diverged = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));

function check(kind: string, file: string, adapter: Adapter): void {
  const id = `${kind}/${file}`;
  const fixture = parseFixture(id, readFileSync(join("conformance/fixtures", kind, file), "utf8"));
  const verdict = compareResult(fixture, adapter(fixture.input));
  if (diverged.has(id)) expect(verdict.match).toBe(false);
  else expect(verdict.match ? "match" : verdict.reason).toBe("match");
}

describe("render fixtures (S17, S18)", () => {
  const files = fixtureFiles("render");
  it("exist", () => expect(files.length).toBeGreaterThan(0));
  it.each(files)("%s", (file) => check("render", file, renderAdapter));
});

describe("evaluate fixtures (S92)", () => {
  const files = fixtureFiles("evaluate");
  it("exist", () => expect(files.length).toBeGreaterThan(0));
  it.each(files)("%s", (file) => check("evaluate", file, evaluateAdapter));
});

describe("as_of and the date functions (evaluate-fixes S1-S3)", () => {
  // 2019-12 to 2026-12-14 is seven full years (SPEC 5.3). Parameters are tried in name order (S91), so
  // age comes before as_of and zage after it.
  it.each(["age", "zage"])("evaluates %s, which calls years_since, after as_of (S1)", (name) => {
    expect(site(`params: {${name}: '=years_since("2019-12")', as_of: "2026-12-14"}\nsite: {v: =${name}, t: "{${name}}"}`)).toEqual({
      v: 7n,
      t: "7",
    });
  });

  it("evaluates age after as_of where the reference reports EVL-11 (S1)", () => {
    expect(ok(fixtureSource("evaluate/case-evaluate-params_date_function_before_as_of")).site).toEqual({ v: 7n });
  });

  it("reads as_of through a parameter that calls years_since (S1)", () => {
    expect(site(`params: {a: =age + 1, age: '=years_since("2019-12")', as_of: "2026-12-14"}\nsite: {v: =a}`)).toEqual({ v: 8n });
  });

  it("is still EVL-11 without as_of (S2)", () => {
    expect(fail(doc(`params: {age: '=years_since("2019-12")'}`))).toEqual({ code: "EVL-11", path: ["params", "age"] });
  });

  it("adds the dependency only for a call of a date function: as_of may be an expression (S2)", () => {
    expect(site(`params: {as_of: =d, d: '=if(1 > 0, "2026-12-14", "x")'}\nsite: {v: =as_of}`)).toEqual({ v: "2026-12-14" });
  });

  it("is EVL-04 when as_of depends on a date function (S3)", () => {
    expect(fail(doc(`params: {as_of: '=years_since("2019-12")'}`))).toEqual({ code: "EVL-04", path: ["params", "as_of"] });
    const through = `params: {as_of: =d, d: '=if(years_since("2019-12") > 0, "2026-12-14", "2026-12-15")'}`;
    expect(fail(doc(through))).toEqual({ code: "EVL-04", path: ["params", "as_of"] });
  });

  it("reads a repeat variable named as_of inside its element, which hides the parameter (SPEC 5.6)", () => {
    const src = `params: {as_of: "2026-12-14"}\nsite: {xs: [{repeat: {as_of: ["2030-01-01"]}, v: '=years_since("2020-01")'}], y: '=years_since("2020-01")'}`;
    expect(site(src)).toEqual({ xs: [{ v: 10n }], y: 6n });
  });
});

describe("ids a template makes equal (evaluate-fixes S4, S5)", () => {
  const level = (body: string) => doc(`params: {k: 1}\nbuildings: [{id: b, unit_types: [{id: t, levels: [{id: lv, ${body}}]}]}]`);
  const levelPath = ["buildings", 0, "unit_types", 0, "levels", 0];
  const nodesPath = [...levelPath, "nodes"];
  const heightsPath = [...levelPath, "spaces", 0, "ceiling", "heights"];
  const levelOf = (body: string) =>
    (ok(level(body)) as { buildings: { unit_types: { levels: Plain[] }[] }[] }).buildings[0]!.unit_types[0]!.levels[0];

  it("rejects p1 and p{k} with k = 1 in a node table with EVL-17 (S4)", () => {
    expect(fail(level("nodes: {p1: [0, 0], 'p{k}': [5, 5]}"))).toEqual({ code: "EVL-17", path: nodesPath });
    expect(fail(level("nodes: {'p{k}': [0, 0], 'p{k * 1}': [5, 5]}"))).toEqual({ code: "EVL-17", path: nodesPath });
    expect(fail(fixtureSource("evaluate/case-evaluate-node_key_template_clash"))).toEqual({ code: "EVL-17", path: nodesPath });
  });

  it("rejects p1 and p{k} with k = 1 in a height table with EVL-17, its keys being node ids (S4)", () => {
    expect(fail(level("spaces: [{id: s, ceiling: {heights: {p1: 2400, 'p{k}': 2600}}}]"))).toEqual({ code: "EVL-17", path: heightsPath });
    expect(fail(fixtureSource("evaluate/case-evaluate-heights_key_template_clash"))).toEqual({ code: "EVL-17", path: heightsPath });
  });

  it("keeps distinct ids (S4)", () => {
    expect(levelOf("nodes: {p1: [0, 0], 'p{k + 1}': [5, 5]}, spaces: [{id: s, ceiling: {heights: {p1: 2400, 'p{k + 1}': 2600}}}]")).toEqual({
      id: "lv",
      nodes: { p1: [0n, 0n], p2: [5n, 5n] },
      spaces: [{ id: "s", ceiling: { heights: { p1: 2400n, p2: 2600n } } }],
    });
  });

  it("rejects an id a repeat in the array form makes twice with EVL-17 (S5)", () => {
    expect(fail(level("nodes: [{id: p2, at: [0, 0]}, {repeat: {i: '1..3'}, id: 'p{i}', at: [=i, 0]}]"))).toEqual({
      code: "EVL-17",
      path: nodesPath,
    });
    expect(fail(level("nodes: [{repeat: {i: '1..2'}, id: 'p{k}', at: [=i, 0]}]"))).toEqual({ code: "EVL-17", path: nodesPath });
    expect((levelOf("nodes: [{id: p0, at: [0, 0]}, {repeat: {i: '1..2'}, id: 'p{i}', at: [=i, 0]}]") as { nodes: Plain }).nodes).toEqual({
      p0: [0n, 0n],
      p1: [1n, 0n],
      p2: [2n, 0n],
    });
  });
});

describe("text is a property of fields, not of variable names or node ids (evaluate-fixes S7, S8)", () => {
  it.each(["line", "name", "label"])("evaluates = values of a repeat variable named %s (S7)", (name) => {
    expect(site(`params: {m: 910}\nsite: {xs: [{repeat: {${name}: ['=2*m', 3]}, v: =${name}}]}`)).toEqual({
      xs: [{ v: 1820n }, { v: 3n }],
    });
  });

  it("evaluates the repeat variable label given =2*m, as it does size, where the reference keeps label's text (S7)", () => {
    expect(ok(fixtureSource("evaluate/case-evaluate-repeat_variable_named_like_text")).listing).toEqual({
      title: "a",
      remarks: [{ line: "1820/1820" }],
    });
  });

  it("keeps = in a text field inside a repeat (S8)", () => {
    expect(site("params: {m: 910}\nsite: {xs: [{repeat: {i: ['=2*m']}, name: =i, v: =i}]}")).toEqual({ xs: [{ name: "=i", v: 1820n }] });
  });

  it("evaluates = values under node ids named like text fields, in node and height tables", () => {
    const src = doc(
      "params: {m: 910}\nbuildings: [{id: b, unit_types: [{id: t, levels: [{id: lv, nodes: {name: ['=2*m', 0], line: [0, =m]}, spaces: [{id: s, ceiling: {heights: {name: =m, line: 2400}}}]}]}]}]",
    );
    const levelOf = (d: { [key: string]: Plain }) => (d as { buildings: { unit_types: { levels: Plain[] }[] }[] }).buildings[0]!.unit_types[0]!.levels[0];
    expect(levelOf(ok(src))).toEqual({
      id: "lv",
      nodes: { name: [1820n, 0n], line: [0n, 910n] },
      spaces: [{ id: "s", ceiling: { heights: { name: 910n, line: 2400n } } }],
    });
    expect(levelOf(ok(fixtureSource("evaluate/case-evaluate-node_id_named_like_text")))).toEqual({
      id: "lv",
      nodes: { line: [1820n, 0n], p: [0n, 0n] },
    });
    expect(levelOf(ok(fixtureSource("evaluate/case-evaluate-heights_id_named_like_text")))).toEqual({
      id: "lv",
      spaces: [{ id: "s", ceiling: { heights: { name: 2400n, line: 2400n } } }],
    });
  });
});

describe("a node named ext (evaluate-fixes S21)", () => {
  const levelOf = (d: { [key: string]: Plain }) => (d as { buildings: { unit_types: { levels: Plain[] }[] }[] }).buildings[0]!.unit_types[0]!.levels[0];

  it("evaluates the point and the height of a node named ext, where the reference keeps the text (S21)", () => {
    const expected = { id: "lv", nodes: { ext: [910n, 0n], p: [0n, 0n] }, spaces: [{ id: "s", ceiling: { heights: { ext: 910n, p: 2400n } } }] };
    expect(levelOf(ok(fixtureSource("evaluate/case-evaluate-node_named_ext")))).toEqual(expected);
  });

  it("keeps the ext field of a level unevaluated beside a node named ext (S21)", () => {
    const src = doc("params: {m: 910}\nbuildings: [{id: b, unit_types: [{id: t, levels: [{id: lv, nodes: {ext: [0, =m]}, ext: {v: =m, nodes: {p: =m}}}]}]}]");
    expect(levelOf(ok(src))).toEqual({ id: "lv", nodes: { ext: [0n, 910n] }, ext: { v: "=m", nodes: { p: "=m" } } });
  });
});

describe("cases before include (evaluate-fixes S10, S11)", () => {
  const top = 'madori: "1.0"\nparams: {big: true}\ncomponents:\n  pt:\n    nodes: {p: [0, 0]}\n';
  const levels = (lv: string) => `${top}buildings:\n  - id: b\n    unit_types:\n      - id: t\n        levels:\n          - ${lv}\n`;
  const LEVEL = ["buildings", 0, "unit_types", 0, "levels", 0];
  type Out = { buildings: { unit_types?: { levels: Plain[] }[]; floors?: Plain[] }[] };
  const levelsOf = (d: { [key: string]: Plain }) => (d as Out).buildings[0]!.unit_types![0]!.levels;
  const withoutProvenance = (d: { [key: string]: Plain }) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== "provenance"));
  const included = [{ id: "lv", nodes: { c_p: [0n, 0n] } }];

  it("applies include in the chosen branch as if written in the level (S10)", () => {
    const viaCases = ok(levels("cases: [{when: =big, then: {id: lv, include: [{component: pt, as: c}]}}, {else: {id: lv}}]"));
    const plainLevel = ok(levels("{id: lv, include: [{component: pt, as: c}]}"));
    expect(withoutProvenance(viaCases)).toEqual(withoutProvenance(plainLevel));
    expect(levelsOf(viaCases)).toEqual(included);
    expect(levelsOf(ok(fixtureSource("evaluate/case-evaluate-level_cases_include")))).toEqual(included);
  });

  it("expands the include cases choose in a level list, a building floor, nested cases, an include list, and an include entry (S10)", () => {
    expect(levelsOf(ok(fixtureSource("evaluate/case-evaluate-levels_value_cases_include")))).toEqual(included);
    expect((ok(fixtureSource("evaluate/case-evaluate-floors_cases_include")) as Out).buildings[0]!.floors).toEqual([
      { id: "f1", nodes: { c_p: [0n, 0n] } },
    ]);
    expect(levelsOf(ok(fixtureSource("evaluate/case-evaluate-level_nested_cases_include")))).toEqual(included);
    expect(levelsOf(ok(fixtureSource("evaluate/case-evaluate-include_value_cases")))).toEqual(included);
    expect(levelsOf(ok(fixtureSource("evaluate/case-evaluate-include_entry_cases")))).toEqual(included);
  });

  it("expands the include cases choose as the whole value of floors (S20)", () => {
    expect((ok(fixtureSource("evaluate/case-evaluate-floors_value_cases_include")) as Out).buildings[0]!.floors).toEqual([
      { id: "f1", nodes: { c_p: [0n, 0n] } },
    ]);
    const floors = (big: boolean) => `${top.replace("big: true", `big: ${big}`)}buildings: [{id: b, floors: {cases: [{when: =big, then: [{id: f1}]}, {else: [{id: f2, include: [{component: pt, as: d}]}]}]}}]\n`;
    expect((ok(floors(false)) as Out).buildings[0]!.floors).toEqual([{ id: "f2", nodes: { d_p: [0n, 0n] } }]);
  });

  it("ignores include in a branch that is not chosen, even of a missing component (S11)", () => {
    expect(levelsOf(ok(levels("cases: [{when: =big, then: {id: lv}}, {else: {id: lv, include: [{component: nope, as: c}]}}]")))).toEqual([
      { id: "lv" },
    ]);
    expect(fail(levels("cases: [{when: =big, then: {id: lv, include: [{component: nope, as: c}]}}, {else: {id: lv}}]"))).toEqual({
      code: "EVL-08",
      path: [...LEVEL, "cases", 0, "then", "include", 0],
    });
    expect(levelsOf(ok(levels("{id: lv, include: [{cases: [{when: =big, then: {component: pt, as: c}}, {else: {component: nope, as: d}}]}]}")))).toEqual(
      included,
    );
    expect(levelsOf(ok(levels("{id: lv, include: {cases: [{when: =big, then: []}, {else: [{component: nope, as: d}]}]}}")))).toEqual([{ id: "lv" }]);
  });

  it("keeps repeat and when on array elements only, also in a chosen branch (EVL-12)", () => {
    expect(fail(levels("cases: [{when: =big, then: {repeat: {i: '1..2'}, id: lv}}, {else: {id: lv}}]"))).toEqual({
      code: "EVL-12",
      path: [...LEVEL, "cases", 0, "then", "repeat"],
    });
    expect(fail(levels("{id: lv, include: [{cases: [{when: =big, then: {repeat: {i: '1..2'}, component: pt, as: c}}, {else: {component: pt, as: d}}]}]}"))).toEqual({
      code: "EVL-12",
      path: [...LEVEL, "include", 0, "cases", 0, "then", "repeat"],
    });
    expect(fail(levels("{id: lv, include: [{cases: [{when: =big, then: {component: pt, as: c, when: false}}, {else: {component: pt, as: d}}]}]}"))).toEqual({
      code: "EVL-12",
      path: [...LEVEL, "include", 0, "cases", 0, "then", "when"],
    });
    expect(fail(doc("params: {big: true}\nlisting: {title: a, remarks: [{cases: [{when: =big, then: {repeat: {i: '1..2'}, line: 'r{i}'}}, {else: {line: x}}]}]}"))).toEqual({
      code: "EVL-12",
      path: ["listing", "remarks", 0, "cases", 0, "then", "repeat"],
    });
  });

  it("resolves cases after repeat and when on the same element", () => {
    expect(levelsOf(ok(levels("repeat: {i: '1..2'}\n            cases: [{when: =i == 1, then: {id: lv1}}, {else: {id: lv2}}]")))).toEqual([
      { id: "lv1" },
      { id: "lv2" },
    ]);
    expect(ok(doc("params: {big: true}\nlisting: {title: a, remarks: [{when: =big, cases: [{when: =big, then: {line: y}}, {else: {line: x}}]}]}")).listing).toEqual({
      title: "a",
      remarks: [{ line: "y" }],
    });
  });

  it("rejects include next to cases with EVL-12, since cases stands alone (SPEC 5.7)", () => {
    expect(fail(levels("{cases: [{else: {id: lv}}], include: [{component: pt, as: c}]}"))).toEqual({ code: "EVL-12", path: LEVEL });
  });

  it("rejects a branch that is not a table with EVL-12", () => {
    expect(fail(levels("cases: [{else: 1}]"))).toEqual({ code: "EVL-12", path: LEVEL });
  });

  it("evaluates a branch that is not a table before rejecting it, so =1/0 there is EVL-03 where it is written", () => {
    expect(fail(levels("cases: [{else: '=1/0'}]"))).toEqual({ code: "EVL-03", path: [...LEVEL, "cases", 0, "else"] });
  });
});

describe("the form of a range (evaluate-fixes S12-S14)", () => {
  const repeatPath = ["site", "xs", 0, "repeat"];
  const range = (r: string) => fail(doc(`params: {n: 1}\nsite: {xs: [{repeat: {i: '${r}'}, v: =i}]}`));

  it.each(["1...3", "1..", "..3", "1..(2", "(1..2", "1..2..3", "=1..3", "n..(2", ""])("rejects '%s' with EVL-06 at the repeat (S12)", (r) => {
    expect(range(r)).toEqual({ code: "EVL-06", path: repeatPath });
  });

  it("is EVL-06 where the reference reports EVL-01 for an end that does not parse (S14)", () => {
    for (const id of [
      "evaluate/case-evaluate-repeat_range_three_dots",
      "evaluate/case-evaluate-repeat_range_open_paren",
      "evaluate/case-evaluate-repeat_range_equals",
      "evaluate/case-evaluate-repeat_range_two_ranges",
    ]) {
      expect(fail(fixtureSource(id)), id).toEqual({
        code: "EVL-06",
        path: ["listing", "remarks", 0, "repeat"],
      });
    }
  });

  it.each([
    ["1..m", "EVL-02"],
    ["1..1/0", "EVL-03"],
    ['1..years_since("2020-01")', "EVL-11"],
    ["1..min()", "EVL-01"],
    ["1..2.5", "EVL-06"],
  ])("keeps the code of an end that parses but does not evaluate: %s is %s (S13)", (r, code) => {
    expect(range(r)).toEqual({ code, path: repeatPath });
  });

  it("keeps EVL-01 for an end that parses by SPEC but nests past this implementation's depth limit", () => {
    const deep = `${"(".repeat(300)}1${")".repeat(300)}`;
    expect(range(`1..${deep}`)).toEqual({ code: "EVL-01", path: repeatPath });
    expect(range(`${deep}..2`)).toEqual({ code: "EVL-01", path: repeatPath });
  });

  it("checks the form of both ends before evaluating either (S12)", () => {
    expect(range("zz..(2")).toEqual({ code: "EVL-06", path: repeatPath });
    expect(fail(fixtureSource("evaluate/case-evaluate-repeat_range_name_open_paren"))).toEqual({
      code: "EVL-06",
      path: ["listing", "remarks", 0, "repeat"],
    });
  });
});

describe("one copy of each evaluator rule and list (evaluator-dedupe)", () => {
  const sourceOf = (file: string) => readFileSync(join("src/core/evaluate", file), "utf8");
  const NOT_EXPANDED = ["params", "components", "imports", "rules", "provenance"];

  // What the walk may evaluate, as [path, expression]: the document body, each component body (those
  // of libraries under the name *, since the walk names them as an include writes them), each default,
  // and each rule's additions. Parameters and rule conditions are evaluated outside the walk.
  function listed(files: Record<string, string>, entry: string): { pairs: Set<string>; components: Set<string> } {
    const pairs = new Set<string>();
    const add = (node: Source, path: Path) => {
      for (const { path: at, source } of expressionsIn(node, undefined, path)) pairs.add(JSON.stringify([at, source]));
    };
    const components = new Set<string>();
    for (const [file, text] of Object.entries(files)) {
      let doc: Source;
      try {
        doc = parseSource(encoder.encode(text), []);
      } catch {
        continue;
      }
      if (!(doc instanceof Map)) continue;
      if (file === entry) add(new Map([...doc].filter(([k]) => !NOT_EXPANDED.includes(k as string))), []);
      const comps = doc.get("components");
      for (const [name, def] of comps instanceof Map ? comps : []) {
        if (!(def instanceof Map)) continue;
        const at = ["components", file === entry ? String(name) : "*"];
        if (file === entry) components.add(String(name));
        add(new Map([...def].filter(([k]) => k !== "params")), at);
        const params = def.get("params");
        for (const [k, decl] of params instanceof Map ? params : []) {
          if (decl instanceof Map && decl.has("default")) add(decl.get("default")!, [...at, "params", String(k)]);
        }
      }
      const rules = doc.get("rules");
      for (const [i, r] of (file === entry && Array.isArray(rules) ? rules : []).entries()) {
        const adds = r instanceof Map ? r.get("add") : undefined;
        for (const [j, a] of (Array.isArray(adds) ? adds : []).entries()) add(a, ["rules", i, "add", j]);
      }
    }
    return { pairs, components };
  }

  function evaluated(run: () => unknown, components: ReadonlySet<string>): Set<string> {
    const record: string[] = [];
    walked.list = record;
    walked.ends = [];
    try {
      run();
    } finally {
      walked.list = undefined;
    }
    return new Set(
      record.map((pair) => {
        const [path, source] = JSON.parse(pair) as [(string | number)[], string];
        if (path[0] === "components" && !components.has(String(path[1]))) path[1] = "*";
        return JSON.stringify([path, source]);
      }),
    );
  }

  function agreement(files: Record<string, string>, entry: string, run: () => { ok: boolean }) {
    const { pairs, components } = listed(files, entry);
    let ok = false;
    const done = evaluated(() => (ok = run().ok), components);
    return { unlisted: [...done].filter((p) => !pairs.has(p)), unwalked: [...pairs].filter((p) => !done.has(p)), ok };
  }

  // Paths a successful walk does not reach, and why.
  const NOT_REACHED: ReadonlyMap<string, readonly (readonly [Path, string])[]> = new Map([
    ["case-components-library_hash_recorded.json", [[["components", "*"], "it imports components it never includes"]]],
    ["case-evaluate-cases_first_true.json", [[["site", "v", "cases", 1], "the first case holds"]]],
    ["case-evaluate-repeat_empty_range.json", [[["site", "xs", 1], "the range is empty"]]],
    ["empty range", [[["site", "ys", 0], "the range is empty"]]],
    [
      "cases",
      [
        [["site", "name", "cases", 1], "the first case holds"],
        [["site", "nodes", "cases", 1], "the first case holds"],
      ],
    ],
  ]);
  const reached = (name: string) => (pair: string) => {
    const path = (JSON.parse(pair) as [Path, string])[0];
    return (NOT_REACHED.get(name) ?? []).every(([skip]) => skip.some((p, i) => path[i] !== p));
  };

  it.each(fixtureFiles("evaluate"))("lists what the walk evaluates in %s, at the same paths (S2)", (file) => {
    const { input } = JSON.parse(readFileSync(join("conformance/fixtures/evaluate", file), "utf8")) as {
      input: { entry: string; files: Record<string, string> };
    };
    const r = agreement(input.files, input.entry, () => ({ ok: "ok" in (evaluateAdapter(input as never) as object) }));
    expect(r.unlisted).toEqual([]);
    if (r.ok) expect(r.unwalked.filter(reached(file))).toEqual([]);
  });

  const component = `components:
  c:
    params: {name: {default: 0}, w: {default: 1}, repeat: {default: 0}, when: {default: 0}}
    nodes: {a: [0, 0]}
`;
  const level = (body: string) => `buildings: [{id: b, unit_types: [{id: t, levels: [{id: lv, ${body}}]}]}]`;
  it.each([
    ["cases", 'site: {name: {cases: [{when: "=k > 0", then: "=k {k}"}, {else: "{k}"}]}, nodes: {cases: [{when: "=k > 0", then: {"a{k}": "=k"}}, {else: {b: "=k"}}]}}'],
    ["ext in an id table", 'site: {nodes: {ext: "=k + 1", "n{k}": "=k * 2"}, ext: {v: "=1/0"}}'],
    ["ranges", 'site: {xs: [{repeat: [{i: "1..k + 1"}, {j: ["=k", "{k}", "=k * 3"]}], v: "{i}-{j}"}]}'],
    ["empty range", 'site: {ys: [{repeat: {i: "1..0"}, v: "=i"}]}'],
    ["an argument named like a text field", `${component}${level('include: [{component: c, as: x, params: {name: "=k + 1", w: "{k}"}}]')}`],
    ["an argument named like a text field that fails", `${component}${level('include: [{component: c, as: x, params: {name: "=1/0"}}]')}`],
    ["arguments named repeat and when", `${component}${level('include: [{component: c, as: x, params: {repeat: "=k + 1", when: "{k}"}}]')}`],
    ["an argument named repeat that fails", `${component}${level('include: [{component: c, as: x, params: {repeat: "=1/0"}}]')}`],
    ["a key with a format", 'site: {nodes: {"p{k:02}": [0, "=k"]}}'],
  ])("lists what the walk evaluates in a document with %s, at the same paths (S2)", (name, body) => {
    const src = doc(`params: {k: 1}\n${body}`);
    const r = agreement({ [ENTRY]: src }, ENTRY, () => run(src));
    expect(r.unlisted).toEqual([]);
    expect(r.ok).toBe(!name.endsWith("fails"));
    if (r.ok) expect(r.unwalked.filter(reached(name))).toEqual([]);
  });

  it.each(["name", "repeat", "when"])("walks an argument named %s as an expression (S9, S12)", (arg) => {
    expect(fail(doc(`${component}${level(`include: [{component: c, as: x, params: {${arg}: "=1/0"}}]`)}`))).toEqual({
      code: "EVL-03",
      path: ["buildings", 0, "unit_types", 0, "levels", 0, "include", 0, "params", arg],
    });
  });

  it("decides text, expressions, templates, and id keys in the classifier alone (S1)", () => {
    for (const file of ["walk.ts", "components.ts"]) {
      expect(sourceOf(file)).not.toMatch(/\b(text_fields|TEXT_FIELDS|NODE_ID_TABLES|RANGE)\b|startsWith\("="\)/);
    }
  });

  it("splits templates into parts in template.ts alone (S13)", () => {
    expect(sourceOf("expressions.ts")).not.toMatch(/"\{\{"|"\}\}"|"\{"|"\}"|lastIndexOf\(":"\)/);
    expect(sourceOf("template.ts").match(/lastIndexOf\(":"\)/g)).toHaveLength(1);
  });

  it("writes the order of a body's fields once, in the lists module (S14)", () => {
    const order = /"nodes",\s*\.\.\.PLANE_LISTS/g;
    for (const file of ["walk.ts", "components.ts"]) expect(sourceOf(file)).not.toMatch(order);
    expect(readFileSync("src/core/data/lists.ts", "utf8").match(order)).toHaveLength(1);
    expect(PLANE_FIELDS).toEqual(["nodes", ...PLANE_LISTS]);
  });

  it("builds TOP_LEVEL from the document schema and NOT_EXPANDED from TOP_LEVEL_ONLY (S4)", () => {
    const index = sourceOf("index.ts");
    expect(/const TOP_LEVEL = (.*);/.exec(index)?.[1]).toBe("new Set([...DOCUMENT_FIELDS, ...TOP_LEVEL_ONLY])");
    expect(/const NOT_EXPANDED = (.*);/.exec(index)?.[1]).toBe('new Set([...TOP_LEVEL_ONLY, "provenance"])');
    expect(DOCUMENT_FIELDS).toEqual(["madori", "listing", "site", "buildings", "provenance"]);
  });

  it("reads a = value as text exactly under model.json's text fields (S6)", () => {
    const fields = new Set<string>(model.text_fields);
    const collect = (node: unknown): void => {
      if (node === null || typeof node !== "object") return;
      for (const [k, v] of Object.entries(node)) {
        if (k === "properties" && v !== null && typeof v === "object") for (const name of Object.keys(v)) fields.add(name);
        collect(v);
      }
    };
    collect(schemas);
    const text = [...fields].filter((f) => classify("=1", f).kind === "template").sort();
    expect(text).toEqual([...model.text_fields].sort());
    expect(classify("=1", undefined)).toEqual({ kind: "expression", source: "1" });
  });

  it("reads the element arrays of a level, their kinds, the node id tables, and the id pattern from the schemas (S6)", () => {
    expect(PLANE_LISTS).toEqual(["edges", "spaces", "openings", "fixtures", "equipment"]);
    expect(PLANE_ELEMENTS).toEqual([
      { list: "edges", kind: "edge" },
      { list: "spaces", kind: "space" },
      { list: "openings", kind: "opening" },
      { list: "fixtures", kind: "fixture" },
      { list: "equipment", kind: "equipment" },
    ]);
    expect(NODE_ID_TABLES).toEqual(new Set(["nodes", "heights"]));
    expect(ID.source).toBe("^[a-z][a-z0-9_]*$");
  });

  it("derives those lists rather than writing them out (S10)", () => {
    const lists = readFileSync("src/core/data/lists.ts", "utf8");
    // nodes is written once, as the first of a body's fields (S14).
    const names = [...PLANE_LISTS, ...PLANE_ELEMENTS.map((e) => e.kind), ...NODE_ID_TABLES, ...DOCUMENT_FIELDS].filter((n) => n !== "nodes");
    expect(names).toEqual(expect.arrayContaining(["edges", "edge", "heights", "site"]));
    for (const name of names) expect(lists).not.toContain(`"${name}"`);
    expect(lists).not.toContain("a-z");
  });

  it("walks a component body in the order of a level's element arrays (S91)", () => {
    const body = (lists: string) => doc(`components:\n  c: {${lists}}\n${level("include: [{component: c, as: x}]")}`);
    expect(fail(body('spaces: [{v: "=1/0"}], edges: [{v: "=nope"}]'))).toEqual({ code: "EVL-02", path: ["components", "c", "edges", 0, "v"] });
    expect(fail(body('spaces: [{v: "=1/0"}]'))).toEqual({ code: "EVL-03", path: ["components", "c", "spaces", 0, "v"] });
    expect(fail(body('openings: [{v: "=nope"}], spaces: [{v: "=1/0"}]'))).toEqual({ code: "EVL-03", path: ["components", "c", "spaces", 0, "v"] });
    expect(fail(body('equipment: [{v: "=nope"}], fixtures: [{v: "=1/0"}]'))).toEqual({ code: "EVL-03", path: ["components", "c", "fixtures", 0, "v"] });
  });

  it("adds the arrays an include brings to a level in the order of a level's element arrays (S6)", () => {
    const src = doc(`components:\n  c: {openings: [{id: o}], spaces: [{id: s}]}\n${level("edges: [{id: e}], include: [{component: c, as: x}]")}`);
    const lv = (ok(src) as { buildings: { unit_types: { levels: { [key: string]: Plain }[] }[] }[] }).buildings[0]!.unit_types[0]!.levels[0]!;
    expect(Object.keys(lv)).toEqual(["id", "edges", "spaces", "openings"]);
  });

  it("names the kinds of an id used twice in the order of a level's element arrays (S6)", () => {
    const house = readFileSync("spec/examples/house.yaml", "utf8");
    expect(house.match(/f1_e01/g)).toHaveLength(1);
    const r = run(house.replace("- id: f1_e01", "- id: stairs"));
    if (!r.ok) throw new Error(r.error.message);
    const messages = validate(r.doc).items.filter((i) => i.code === "ID-01").map((i) => i.message);
    expect(messages).toEqual([expect.stringContaining('id "stairs" is used twice (edge and space)')]);
  });

  it("checks the form of cases only as far as it chooses, and templates as it renders them", () => {
    expect(site('site: {a: {cases: [{when: "=true", then: 1}, {bogus: 1}, {else: 2}]}}')).toEqual({ a: 1n });
    expect(fail(doc('site: {a: {cases: [{when: "=1/0", then: 1}, {bogus: 1}, {else: 2}]}}'))).toEqual({
      code: "EVL-03",
      path: ["site", "a", "cases", 0, "when"],
    });
    expect(fail(doc('site: {a: "{1/0} {"}'))).toEqual({ code: "EVL-03", path: ["site", "a"] });
  });

  it("leaves the additions of a rule that holds for no unit unrendered", () => {
    const { input } = JSON.parse(readFileSync("conformance/fixtures/evaluate/case-rules-rule_no_units_hit.json", "utf8")) as {
      input: { entry: string; files: Record<string, string> };
    };
    const files = { ...input.files, [input.entry]: input.files[input.entry]!.replace("    equipment: []", '    equipment: [{id: z, v: "x}y"}]') };
    expect(files[input.entry]).toContain('"x}y"');
    expect("ok" in (evaluateAdapter({ ...input, files } as never) as object)).toBe(true);
  });

  it("orders component defaults by the names their expressions and templates read (SPEC 5.5)", () => {
    const src = doc(`components:
  c:
    params: {a: {default: "=b * 2"}, b: {default: "{c}"}, c: {default: 3}}
    nodes: {"p{a}": [0, 0]}
${level("include: [{component: c, as: x}]")}`);
    expect(fail(src)).toEqual({ code: "EVL-03", path: ["components", "c", "params", "a"] });
    const ok2 = ok(src.replace('"=b * 2"', '"{b}{b}"'));
    expect(Object.keys((ok2 as { buildings: { unit_types: { levels: { nodes: Plain }[] }[] }[] }).buildings[0]!.unit_types[0]!.levels[0]!.nodes as object)).toEqual(["x_p33"]);
  });
});
