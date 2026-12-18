import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toData } from "../scripts/adapters/validate.ts";
import { parseDivergences, type ValueObject } from "../scripts/lib/fixtures.ts";
import type { Data, DataMap } from "../src/core/evaluate/data.ts";
import { validate } from "../src/core/index.ts";
import { compareToLength, exceedsCeiling } from "../src/core/validate/heights.ts";
import { Plane } from "../src/core/validate/model.ts";
import { actualCodes, codeDifference, loadValidateFixture, onlyPrefixes, validateFixtures } from "./support/validate.ts";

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
    const fixture = fixtures.find((f) => f.id === "validate/case-validate-fixture_out_by_half.json")!;
    expect(divergent).toContain(fixture.id);
    expect(codeDifference(fixture, keep)).toEqual({ missing: [], extra: ["error FIX-01"] });
  });
});

// Rules no fixture decides; the expected codes come from SPEC. A fixture's document as the validator
// receives it (integers are bigint), free to modify.
type Obj = { [key: string]: Data };

const doc = (name: string): Obj => toData((loadValidateFixture(`${name}.json`).input as ValueObject).doc!) as Obj;
const at = (d: Obj, ...path: (string | number)[]): Obj =>
  path.reduce<Obj>((x, k) => (x as unknown as Record<string | number, Obj>)[k]!, d);
const pt = (x: number, y: number) => [BigInt(x), BigInt(y)];
const report = (d: Obj) => validate(d).items.map((i) => `${i.severity} ${i.code}`);

// example-minimal_1k: one level lv1, room (0..2730, 0..3640) and kitchen (2730..4550, 0..3640).
const minimal = () => doc("example-minimal_1k");
const lv1 = (d: Obj) => at(d, "buildings", 0, "unit_types", 0, "levels", 0);
const equipment = (d: Obj) => lv1(d).equipment as Obj[];
// example-apartment: building floor bf2 with corridor2 (c1..c4) and stairs_c, whose wall bf2_s12 runs
// 1820 mm from (10920, -1000) to (12740, -1000).
const apartment = () => doc("example-apartment");
const bf2 = (d: Obj) => at(d, "buildings", 0, "floors", 0);
const floorSpace = (d: Obj, id: string) => (bf2(d).spaces as Obj[]).find((s) => s.id === id)!;

describe("EQP-04 on positioned equipment (SPEC 4.5, 4.12)", () => {
  it.each(["outlet_w1", "light1"])("rejects quantity 1 on %s", (id) => {
    const d = minimal();
    equipment(d).find((q) => q.id === id)!.quantity = 1n;
    expect(report(d)).toEqual(["error EQP-04"]);
  });

  it("rejects quantity 1 on floor equipment", () => {
    const d = minimal();
    equipment(d).push({ id: "od", type: "outdoor_unit", quantity: 1n, mount: { kind: "floor", space: "kitchen", at: pt(3000, 1000) } });
    expect(report(d)).toEqual(["error EQP-04"]);
  });

  it("accepts quantity 1 on equipment without a position", () => {
    const d = minimal();
    equipment(d).push({ id: "fh", type: "floor_heating", quantity: 1n, mount: { kind: "space", space: "room" } });
    expect(report(d)).toEqual([]);
  });
});

describe("ceilings and opening tops on building floors (H3D-01, H3D-02, H3D-03, OPN-06, SPEC 4.4)", () => {
  it("accepts the building floor as written", () => expect(report(apartment())).toEqual([]));

  it("reports a sloped ceiling without the height of every ring node (H3D-01)", () => {
    const d = apartment();
    floorSpace(d, "corridor2").ceiling = { heights: { c1: 2400n, c2: 2400n, c3: 2400n } };
    expect(report(d)).toEqual(["error H3D-01"]);
  });

  it("reports sloped ceiling heights off one plane (H3D-02)", () => {
    const d = apartment();
    floorSpace(d, "corridor2").ceiling = { heights: { c1: 2400n, c2: 2400n, c3: 2400n, c4: 2401n } };
    expect(report(d)).toEqual(["error H3D-02"]);
  });

  it("reports a ceiling not above the floor (H3D-03)", () => {
    const d = apartment();
    Object.assign(floorSpace(d, "corridor2"), { floor_offset_mm: 2400n, ceiling: { height_mm: 2400n } });
    expect(report(d)).toEqual(["error H3D-03"]);
  });

  it("reports an opening whose top is above the ceiling, and not one that reaches it (OPN-06)", () => {
    const d = apartment();
    floorSpace(d, "stairs_c").ceiling = { height_mm: 2000n };
    const window = { style: "fixed", sill_mm: 0n };
    bf2(d).openings = [{ id: "w1", edge: "bf2_s12", kind: "window", offset_mm: 100n, width_mm: 600n, height_mm: 2000n, window }];
    expect(report(d)).toEqual([]);
    at(bf2(d), "openings", 0).height_mm = 2001n;
    expect(report(d)).toEqual(["error OPN-06"]);
  });
});

describe("stairs whose outline does not close (STR-01, SPEC 4.4)", () => {
  // The kitchen becomes stairs that go up to their own level.
  const stairs = () => {
    const d = minimal();
    const kitchen = (lv1(d).spaces as Obj[]).find((s) => s.id === "kitchen")!;
    Object.assign(kitchen, { kind: "stairs", spec: { to_level: "lv1", run: { from: pt(3000, 500), to: pt(3000, 3000) } } });
    return d;
  };

  it("reports to_level on a closed outline", () => expect(report(stairs())).toContain("error STR-01"));

  it("still reports to_level when the outline loses an edge", () => {
    const d = stairs();
    lv1(d).edges = (lv1(d).edges as Obj[]).filter((e) => e.id !== "w_bc");
    expect(report(d)).toContain("error STR-01");
  });
});

describe("switch group ids (ELE-04, ELE-05, SPEC 3.2, 4.5, 5.9 item 3)", () => {
  // A group id names a set of switches, not an element: 3.2 lists no group among the scoped ids, and
  // 5.9 item 3 names switch groups apart from equipment. So a group may share its id with a switch.
  const switches = (groupTarget: string) => {
    const d = minimal();
    const wall = (offset: bigint) => ({ kind: "wall", edge: "w_fa", face: "room", offset_mm: offset, height_mm: 1200n });
    equipment(d).push(
      { id: "light2", type: "light", mount: { kind: "ceiling", space: "kitchen", at: pt(3600, 1800) } },
      { id: "sw", type: "switch", controls: ["light1"], mount: wall(2000n), spec: { ways: 1n } },
      { id: "sw3a", type: "switch", controls: [groupTarget], group: "sw", mount: wall(2400n), spec: { ways: 3n } },
      { id: "sw3b", type: "switch", controls: [groupTarget], group: "sw", mount: wall(2800n), spec: { ways: 3n } },
    );
    return d;
  };

  it("keeps a one-way switch out of the group with its id", () => expect(report(switches("light2"))).toEqual([]));

  it("counts that switch and that group as two controllers of one light", () => {
    expect(report(switches("light1"))).toEqual(["error ELE-05"]);
  });
});

describe("a non-window opening with no space on either side (SPEC 4.4, 8.3)", () => {
  // A free-standing wall x -> y north of the unit, with a door, and a light on the wall at door height.
  const loose = () => {
    const d = minimal();
    Object.assign(lv1(d).nodes as Obj, { x: pt(0, 5000), y: pt(2000, 5000) });
    (lv1(d).edges as Obj[]).push({ id: "w_xy", from: "x", to: "y", kind: "wall", wall: { thickness_mm: 100n } });
    const door = { leaf: "single", into: "exterior", hinge: "from", role: "interior" };
    (lv1(d).openings as Obj[]).push({ id: "dx", edge: "w_xy", kind: "door", offset_mm: 500n, width_mm: 800n, height_mm: 2000n, door });
    equipment(d).push({ id: "lamp", type: "light", mount: { kind: "wall", edge: "w_xy", face: "exterior", offset_mm: 900n, height_mm: 1000n } });
    return d;
  };

  it("has an unknown bottom, so wall equipment along it is only a warning", () => {
    expect(report(loose()).filter((c) => c.endsWith("EQP-02"))).toEqual(["warning EQP-02"]);
  });
});
