import { describe, expect, it } from "vitest";
import {
  compareResult,
  DateValue,
  decode,
  differences,
  type Fixture,
  Num,
  parseDivergences,
  parseFixture,
  parseFixtureJson,
  valuesEqual,
} from "../scripts/lib/fixtures.ts";

const BIG = 2n ** 53n + 1n;

function fixture(kind: Fixture["kind"], body: Record<string, unknown>): Fixture {
  return parseFixture(`${kind}/t.json`, JSON.stringify({ kind, origin: "random", title: null, input: {}, ...body }));
}

describe("decoding values", () => {
  it("keeps $int and $frac above 2^53 exact", () => {
    const v = parseFixtureJson(`[{"$int": "${BIG}"}, {"$frac": "-${BIG}/2"}]`) as Num[];
    expect([v[0]!.num, v[0]!.den]).toEqual([BIG, 1n]);
    expect([v[1]!.num, v[1]!.den]).toEqual([-BIG, 2n]);
  });

  it("keeps a bare integer above 2^53 exact", () => {
    const v = parseFixtureJson(`${BIG}`) as Num;
    expect(v.num).toBe(BIG);
  });

  it("reads decimals and adapter numbers as the same rational", () => {
    expect(valuesEqual(parseFixtureJson("0.1"), decode({ $frac: "1/10" }))).toBe(true);
    expect(valuesEqual(parseFixtureJson("1.0"), decode(1n))).toBe(true);
    expect(valuesEqual(parseFixtureJson("1e-7"), decode(1e-7))).toBe(true);
    expect(valuesEqual(parseFixtureJson("26.4992"), decode(26.4992))).toBe(true);
    expect(valuesEqual(decode(0.1), decode(0.2))).toBe(false);
  });

  it("reduces fractions", () => {
    const v = decode({ $frac: "6/4" }) as Num;
    expect([v.num, v.den]).toEqual([3n, 2n]);
  });

  it("reads $date and $datetime", () => {
    expect(parseFixtureJson(`{"$date": "2026-12-18"}`)).toEqual(new DateValue("date", "2026-12-18"));
    expect(valuesEqual(decode({ $date: "2026-12-18" }), "2026-12-18")).toBe(false);
    expect(valuesEqual(decode({ $date: "2026-12-18" }), decode({ $datetime: "2026-12-18" }))).toBe(false);
  });

  it("rejects unknown tags and non-finite numbers", () => {
    expect(() => decode({ $set: "x" })).toThrow("unknown tag");
    expect(() => decode(Number.NaN)).toThrow("non-finite");
  });
});

describe("comparing values", () => {
  it("ignores object key order", () => {
    expect(valuesEqual(decode({ a: 1, b: [2] }), decode({ b: [2], a: 1 }))).toBe(true);
  });

  it("compares array order", () => {
    expect(valuesEqual(decode([1, 2]), decode([2, 1]))).toBe(false);
  });

  it("reports missing and extra keys", () => {
    expect(differences(decode({ a: 1 }), decode({ b: 1 })).map((d) => d.detail)).toEqual(["missing", "unexpected 1"]);
  });
});

describe("comparing a case", () => {
  it("compares validate results as a set of (severity, code)", () => {
    const f = fixture("validate", {
      expect: { ok: { items: [["error", "SCH-01", "a"], ["error", "SCH-01", "b"], ["warning", "EDG-02", "c"]] } },
    });
    const same = { ok: { items: [["warning", "EDG-02", "x"], ["error", "SCH-01", "y"]] } };
    expect(compareResult(f, same)).toEqual({ match: true, floatLastUnit: false });
    const other = { ok: { items: [["error", "SCH-01", "y"], ["error", "EDG-02", "x"]] } };
    expect(compareResult(f, other).match).toBe(false);
  });

  it("ignores provenance.evaluator in resolved documents", () => {
    const doc = (name: string, sha: string) => ({ ok: { madori: "1.0", provenance: { evaluator: { name }, source_sha256: sha } } });
    const f = fixture("evaluate", { expect: doc("madori-reference-evaluator", "aa") });
    expect(compareResult(f, doc("madori-ts-evaluator", "aa")).match).toBe(true);
    expect(compareResult(f, doc("madori-ts-evaluator", "bb")).match).toBe(false);
  });

  it("ignores build.generator and compares build issues as a set", () => {
    const out = (generator: string, source: string, issues: unknown[]) => ({
      ok: { build: { generator: { name: generator }, source }, units: [], issues },
    });
    const issue = (code: string, message: string) => ({ code, severity: "warning", message });
    const f = fixture("build", { expect: out("madori-reference", "a.yaml", [issue("EDG-02", "a"), issue("EDG-02", "b")]) });
    expect(compareResult(f, out("madori-ts", "a.yaml", [issue("EDG-02", "x")])).match).toBe(true);
    expect(compareResult(f, out("madori-ts", "b.yaml", [issue("EDG-02", "x")])).match).toBe(false);
    expect(compareResult(f, out("madori-ts", "a.yaml", [issue("EQP-02", "x")])).match).toBe(false);
  });

  it("maps a rejected build to {ok: false}", () => {
    const f = fixture("build", { expect: { error: { kind: "rejected", message: "m" } } });
    expect(compareResult(f, { error: { kind: "rejected" } }).match).toBe(true);
    expect(compareResult(f, { ok: {} }).match).toBe(false);
  });

  it("compares evaluation errors by code and path, not message", () => {
    const f = fixture("expr", { expect: { error: { kind: "eval", code: "EVL-03", path: ["a", 0], message: "m" } } });
    expect(compareResult(f, { error: { kind: "eval", code: "EVL-03", path: ["a", 0n], message: "other" } }).match).toBe(true);
    expect(compareResult(f, { error: { kind: "eval", code: "EVL-03", path: ["a", 1] } }).match).toBe(false);
    expect(compareResult(f, { error: { kind: "eval", code: "EVL-04", path: ["a", 0] } }).match).toBe(false);
  });

  it("never matches a reference crash", () => {
    const f = fixture("evaluate", { expect: { error: { kind: "crash", exception: "IndexError", message: "m" } } });
    expect(compareResult(f, { error: { kind: "crash", exception: "IndexError", message: "m" } }).match).toBe(false);
  });

  it("accepts a number difference only when float_check lists a near site", () => {
    const expectOk = { ok: { signed_area: 1.5, area_mm2: 2 } };
    const near = { sites: 1, exact_boundary_sites: 0, min_margin: null, near: [{ site: "area_mm2" }], reference_matches_exact: false };
    const far = { ...near, near: [] };
    const got = { ok: { signed_area: 1.4999999999999998, area_mm2: 1 } };
    expect(compareResult(fixture("geom_area", { expect: expectOk, float_check: near }), got)).toEqual({ match: true, floatLastUnit: true });
    expect(compareResult(fixture("geom_area", { expect: expectOk, float_check: far }), got).match).toBe(false);
    expect(compareResult(fixture("geom_area", { expect: expectOk, float_check: near }), { ok: { signed_area: 1.5 } }).match).toBe(false);
  });

  it("accepts a difference at a correctly_rounded path only when it equals the listed value", () => {
    const expectOk = { ok: { area: 2.5, outline: [[1.25, 1.5000000000000002], [3, 4]] } };
    const check = { correctly_rounded: [{ path: ["outline", 0, 1], value: 1.5 }] };
    const f = fixture("geom_offset", { expect: expectOk, float_check: check });
    const outline = (y: number) => ({ ok: { area: 2.5, outline: [[1.25, y], [3, 4]] } });
    expect(compareResult(f, outline(1.5000000000000002))).toEqual({ match: true, floatLastUnit: false });
    expect(compareResult(f, outline(1.5))).toEqual({ match: true, floatLastUnit: true });
    expect(compareResult(f, outline(1.5000000000000004)).match).toBe(false);
    expect(compareResult(f, { ok: { area: 2.4, outline: [[1.25, 1.5], [3, 4]] } }).match).toBe(false);
  });

  it("accepts a whole subtree listed under correctly_rounded", () => {
    const f = fixture("geom_edge_points", {
      expect: { ok: [[0, 0], [1, 1], [2, 0]] },
      float_check: { correctly_rounded: [{ path: [], value: [[0, 0], [0.5, 0.75], [1, 1], [2, 0]] }] },
    });
    expect(compareResult(f, { ok: [[0, 0], [0.5, 0.75], [1, 1], [2, 0]] }).match).toBe(true);
    expect(compareResult(f, { ok: [[0, 0], [0.5, 0.7], [1, 1], [2, 0]] }).match).toBe(false);
  });

  it("treats a malformed adapter result as a mismatch", () => {
    const f = fixture("expr", { expect: { ok: 1 } });
    expect(compareResult(f, 1).match).toBe(false);
    expect(compareResult(f, { ok: 1, error: {} }).match).toBe(false);
  });
});

describe("divergences", () => {
  it("reads an empty list", () => {
    expect(parseDivergences("# comment\n[]\n")).toEqual([]);
  });

  it("flags missing fields except for float-last-unit", () => {
    const [full, partial, float] = parseDivergences(`
- {case: a/b.json, type: spec-governs, spec: "8.2", reference: r, ts: t, test: x}
- {case: a/c.json, type: spec-governs, spec: "8.2", reference: r, ts: t}
- {case: a/d.json, type: float-last-unit}
`);
    expect(full!.problems).toEqual([]);
    expect(partial!.problems).toEqual(["missing test"]);
    expect(float!.problems).toEqual([]);
  });

  it("needs all six fields for any type but float-last-unit", () => {
    const rest = ["missing spec", "missing reference", "missing ts", "missing test"];
    const [bare, unknown, untyped] = parseDivergences(`
- {case: a/b.json, type: spec-governs}
- {case: a/c.json, type: other}
- {case: a/d.json}
`);
    expect(bare!.problems).toEqual(rest);
    expect(unknown!.problems).toEqual([...rest, "type must be one of spec-governs, float-last-unit"]);
    expect(untyped!.problems).toEqual(["missing type", ...rest]);
  });

  it("flags an unknown type even when every field is there", () => {
    const [entry] = parseDivergences(`- {case: a/b.json, type: spec, spec: "8.2", reference: r, ts: t, test: x}`);
    expect(entry!.problems).toEqual(["type must be one of spec-governs, float-last-unit"]);
  });

  it("counts an empty or non-string value as missing", () => {
    const [empty, number, noCase] = parseDivergences(`
- {case: a/b.json, type: spec-governs, spec: "", reference: r, ts: t, test: x}
- {case: a/c.json, type: spec-governs, spec: 8.2, reference: r, ts: t, test: x}
- {case: "", type: float-last-unit}
`);
    expect(empty!.problems).toEqual(["missing spec"]);
    expect(number!.problems).toEqual(["missing spec"]);
    expect([noCase!.case, noCase!.problems]).toEqual([undefined, ["missing case"]]);
  });

  it("flags an entry that is not a mapping", () => {
    expect(parseDivergences("- a/b.json\n- [a/c.json]\n")).toEqual([
      { case: undefined, type: undefined, problems: ["entry 0 is not a mapping"] },
      { case: undefined, type: undefined, problems: ["entry 1 is not a mapping"] },
    ]);
  });

  it("rejects a file that is not a list", () => {
    expect(() => parseDivergences("case: a/b.json\n")).toThrow("must be a YAML list");
  });
});
