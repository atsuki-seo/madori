import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseDivergences } from "../scripts/lib/fixtures.ts";
import type { DataMap } from "../src/core/evaluate/data.ts";
import { compareToLength, exceedsCeiling } from "../src/core/validate/heights.ts";
import { Plane } from "../src/core/validate/model.ts";
import { actualCodes, codeDifference, onlyPrefixes, validateFixtures } from "./support/validate.ts";

const PREFIXES = ["OPN", "FIX", "EQP", "ELE", "H3D", "MEZ", "STR", "UNT", "LAY"];
const keep = onlyPrefixes(PREFIXES);
const fixtures = validateFixtures();
const byName = (name: string) => fixtures.find((f) => f.id === `validate/${name}.json`)!;
const divergent = new Set(
  parseDivergences(readFileSync("conformance/divergences.yaml", "utf8"))
    .map((d) => `${d.case}`)
    .filter((c) => c.startsWith("validate/")),
);

describe("validation fixtures, restricted to OPN, FIX, EQP, ELE, H3D, MEZ, STR, UNT, and LAY (S53)", () => {
  it("covers every recorded validation", () => expect(fixtures.length).toBeGreaterThanOrEqual(108));

  it.each(fixtures.filter((f) => !divergent.has(f.id)).map((f) => [f.id, f] as const))("%s", (_id, fixture) => {
    expect(codeDifference(fixture, keep)).toEqual({ missing: [], extra: [] });
  });
});

describe("EQP-02 with an unknown height (S80)", () => {
  it.each([
    "eqp02_unknown_equipment_height",
    "eqp02_unknown_window_height",
    "eqp02_unknown_sill",
  ])("%s is a warning, not an error", (name) => {
    const codes = actualCodes(byName(`case-validate-${name}`));
    expect(codes).toContain("warning EQP-02");
    expect(codes).not.toContain("error EQP-02");
  });

  it("is an error when the equipment height lies in the window's span", () => {
    const codes = actualCodes(byName("case-validate-eqp02_inside_window"));
    expect(codes).toContain("error EQP-02");
    expect(codes).not.toContain("warning EQP-02");
  });

  it.each(["eqp02_above_window", "eqp02_at_window_edge"])("%s reports no EQP-02", (name) => {
    const codes = [...actualCodes(byName(`case-validate-${name}`))];
    expect(codes.filter((c) => c.endsWith("EQP-02"))).toEqual([]);
  });
});

// A sloped ceiling z = 2000 + x over the triangle a(0,0), b(1000,1000), c(0,1000), plus the flat
// square d(1000,0) under a 2400 mm default.
function slopedPlane(): Plane {
  const xy = (x: number, y: number) => [BigInt(x), BigInt(y)];
  const edge = (id: string, from: string, to: string) => ({ id, from, to, kind: "wall" });
  return new Plane(
    {
      id: "lv",
      nodes: { a: xy(0, 0), b: xy(1000, 1000), c: xy(0, 1000), d: xy(1000, 0) },
      edges: [edge("ab", "a", "b"), edge("bc", "b", "c"), edge("ca", "c", "a"), edge("ad", "a", "d"), edge("db", "d", "b")],
      spaces: [
        { id: "slope", kind: "western", boundary: ["a", "b", "c"], ceiling: { heights: { a: 2000n, b: 3000n, c: 2000n } } },
        { id: "flat", kind: "western", boundary: ["a", "d", "b"] },
      ],
    } as unknown as DataMap,
    "t/lv",
  );
}

describe("ceiling heights along an edge (SPEC 4.4, 8.2)", () => {
  const p = slopedPlane();

  it("decides a top against a sloped ceiling exactly, ties not exceeding", () => {
    // Along bc (from x = 1000 down to x = 0), 250 mm from b the ceiling is exactly 2750 mm.
    expect(exceedsCeiling(p, 2400n, "slope", "bc", 500n, 2750n)).toBe(false);
    expect(exceedsCeiling(p, 2400n, "slope", "bc", 500n, 2751n)).toBe(true);
  });

  it("compares against an irrational position on a diagonal edge", () => {
    // 1000 mm along ab, x = 1000 / sqrt(2) = 707.1..., so the ceiling is 2707.1... mm.
    expect(exceedsCeiling(p, 2400n, "slope", "ab", 2000n, 2707n)).toBe(false);
    expect(exceedsCeiling(p, 2400n, "slope", "ab", 2000n, 2708n)).toBe(true);
  });

  it("clamps a position past the end of the edge to its end", () => {
    expect(exceedsCeiling(p, 2400n, "slope", "ab", 4000n, 3000n)).toBe(false);
    expect(exceedsCeiling(p, 2400n, "slope", "ab", 4000n, 3001n)).toBe(true);
  });

  it("uses the level default for a space without a ceiling, and knows none without it", () => {
    expect(exceedsCeiling(p, 2400n, "flat", "ad", 0n, 2400n)).toBe(false);
    expect(exceedsCeiling(p, 2400n, "flat", "ad", 0n, 2401n)).toBe(true);
    expect(exceedsCeiling(p, undefined, "flat", "ad", 0n, 9999n)).toBeUndefined();
  });

  it("compares a half-millimetre position with an irrational length exactly", () => {
    // ab is 1000 sqrt(2) = 1414.2... mm long.
    expect(compareToLength(p, "ab", 2828n)).toBe(-1);
    expect(compareToLength(p, "ab", 2829n)).toBe(1);
    expect(compareToLength(p, "ad", 2000n)).toBe(0);
  });
});

describe("containment without tolerance (SPEC 8.2)", () => {
  it("reports FIX-01 for a footprint 0.5 mm outside its space", () => {
    const fixture = byName("case-validate-fixture_out_by_half");
    expect(divergent).toContain(fixture.id);
    expect(codeDifference(fixture, keep)).toEqual({ missing: [], extra: ["error FIX-01"] });
  });
});
