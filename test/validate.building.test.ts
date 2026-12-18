import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toData } from "../scripts/adapters/validate.ts";
import { parseDivergences, type ValueObject } from "../scripts/lib/fixtures.ts";
import type { Data } from "../src/core/evaluate/data.ts";
import { gridRing } from "../src/core/geom/arc.ts";
import { coveredOnLeft } from "../src/core/geom/cover.ts";
import { type IPoint, type IRegion, overlaps } from "../src/core/geom/exact.ts";
import { validate } from "../src/core/index.ts";
import { placedRegion } from "../src/core/validate/building.ts";
import { Plane } from "../src/core/validate/model.ts";
import { codeDifference, loadValidateFixture, onlyPrefixes, validateFixtures } from "./support/validate.ts";

const MINE = ["BLD", "ROOF", "SITE", "EXT"];
const fixtures = validateFixtures();
const listed = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));

describe("validation fixtures, restricted to BLD, ROOF, SITE, and EXT (S53)", () => {
  it("covers every recorded validation", () => expect(fixtures.length).toBeGreaterThanOrEqual(108));

  it.each(fixtures.filter((f) => !listed.has(f.id)).map((f) => [f.id, f] as const))("%s", (_id, fixture) => {
    expect(codeDifference(fixture, onlyPrefixes(MINE))).toEqual({ missing: [], extra: [] });
  });
});

// A fixture's document as the validator receives it (integers are bigint), free to modify.
type Obj = { [key: string]: Data };

function doc(name: string): Obj {
  return toData((loadValidateFixture(`${name}.json`).input as ValueObject).doc!) as Obj;
}

// The codes of this group that the validator reports. A document the schema rejects reports none of
// them, so it would pass every "accepts" case; it fails here instead.
function codes(d: Obj): string[] {
  const all = validate(d).items.map((i) => i.code);
  expect(all).not.toContain("SCH-01");
  return [...new Set(all.filter((c) => MINE.includes(c.split("-")[0]!)))].sort();
}

const at = (d: Obj, ...path: (string | number)[]): Obj =>
  path.reduce<Obj>((x, k) => (x as unknown as Record<string | number, Obj>)[k]!, d);
const pt = (x: number, y: number) => [BigInt(x), BigInt(y)];

// example-apartment: floor bf2 has a corridor (0..10920, 7280..8780) above three 3640 mm wide units on
// y <= 7280: u201 at x 0..3640, u202 (mirrored) at 3640..7280, u203 at 7280..10920; stairs at 10920..12740.
const apartment = () => doc("example-apartment");
const bf2 = (d: Obj) => at(d, "buildings", 0, "floors", 0);
const unit = (d: Obj, i: number) => at(d, "buildings", 0, "units", i);

function addTriangle(floor: Obj, id: string, a: [number, number], b: [number, number], c: [number, number]) {
  const nodes = floor.nodes as Obj;
  const names = [`${id}_a`, `${id}_b`, `${id}_c`];
  [a, b, c].forEach(([x, y], i) => (nodes[names[i]!] = pt(x, y)));
  const edges = floor.edges as Obj[];
  names.forEach((n, i) => {
    edges.push({ id: `${id}_e${i}`, from: n, to: names[(i + 1) % 3]!, kind: "wall", wall: { thickness_mm: 100n } });
  });
  (floor.spaces as Obj[]).push({ id, kind: "common_corridor", boundary: names });
}

describe("units on building floors (BLD-03, BLD-08, SPEC 4.6, 8.2)", () => {
  it("accepts units that only touch each other and the common areas", () => {
    expect(codes(apartment())).toEqual([]);
  });

  it("reports units that overlap by 1 mm", () => {
    const d = apartment();
    (unit(d, 1).placement as Obj).origin = pt(7281, 0);
    expect(codes(d)).toContain("BLD-03");
  });

  it("reports a common area that overlaps a unit by 0.5 mm2 (no area threshold)", () => {
    const d = apartment();
    addTriangle(bf2(d), "nook", [100, 7279], [101, 7279], [100, 7280]);
    expect(codes(d)).toEqual(["BLD-03"]);
  });

  it("accepts a common area that touches a unit along a 1 mm edge", () => {
    const d = apartment();
    addTriangle(bf2(d), "nook", [100, 7280], [101, 7280], [100, 7281]);
    expect(codes(d)).toEqual([]);
  });

  it("reports a virtual boundary whose open side has a 1 mm gap between units", () => {
    const d = apartment();
    (unit(d, 2).placement as Obj).origin = pt(7281, 0);
    expect(codes(d)).toContain("BLD-08");
  });

  it("reports a virtual boundary whose open side has no unit at all", () => {
    const d = apartment();
    (at(d, "buildings", 0).units as Obj[]).splice(2, 1);
    expect(codes(d)).toEqual(["BLD-08"]);
  });

  it("checks every building floor when two share a number", () => {
    // Without u203, the virtual edges of bf2 are not covered; a second floor bf2b numbered 2 repeats bf2.
    const d = apartment();
    (at(d, "buildings", 0).units as Obj[]).splice(2, 1);
    (at(d, "buildings", 0).floors as Obj[]).push({ ...structuredClone(bf2(d)), id: "bf2b" });
    const floors = validate(d)
      .items.filter((i) => i.code === "BLD-08")
      .map((i) => i.message.split(" ")[0]);
    expect([...new Set(floors)].sort()).toEqual(["bldg/bf2", "bldg/bf2b"]);
  });

  it("tells units apart by position, not by id", () => {
    // u202 takes the id u201 and moves 1 mm west, onto u201.
    const d = apartment();
    Object.assign(unit(d, 1), { id: "u201", placement: { ...(unit(d, 1).placement as Obj), origin: pt(7279, 0) } });
    expect(codes(d)).toContain("BLD-03");
  });
});

describe("open sides covered exactly (BLD-08)", () => {
  const sq = (x0: number, y0: number, x1: number, y1: number): IRegion => [
    [
      [BigInt(x0), BigInt(y0)],
      [BigInt(x1), BigInt(y0)],
      [BigInt(x1), BigInt(y1)],
      [BigInt(x0), BigInt(y1)],
    ],
  ];
  const p: IPoint = [0n, 0n];
  const r: IPoint = [10n, 0n];

  it("needs the regions on the left of the segment, not the right", () => {
    expect(coveredOnLeft(p, r, [sq(0, 0, 10, 5)])).toBe(true);
    expect(coveredOnLeft(p, r, [sq(0, -5, 10, 0)])).toBe(false);
    expect(coveredOnLeft(r, p, [sq(0, -5, 10, 0)])).toBe(true);
  });

  it("accepts regions that meet without a gap and rejects a gap of one unit", () => {
    expect(coveredOnLeft(p, r, [sq(0, 0, 4, 5), sq(4, 0, 10, 5)])).toBe(true);
    expect(coveredOnLeft(p, r, [sq(0, 0, 4, 5), sq(5, 0, 10, 5)])).toBe(false);
    expect(coveredOnLeft(p, r, [sq(-1, -1, 11, 5)])).toBe(true);
  });
});

describe("arcs shared by a placed unit and a building floor (S54)", () => {
  // A 1000 mm square whose east edge b -> c bulges 200 mm into it (to the left of b -> c). Placed rotated
  // 180° at (5000, 1000), or mirrored at (5000, 0), it covers x 4000..5000 and its west edge bulges east.
  const level: Obj = {
    id: "lv",
    nodes: { a: pt(0, 0), b: pt(1000, 0), c: pt(1000, 1000), d: pt(0, 1000) },
    edges: [
      { id: "ab", from: "a", to: "b", kind: "wall" },
      { id: "bc", from: "b", to: "c", kind: "wall", arc: { sagitta_mm: 200n } },
      { id: "cd", from: "c", to: "d", kind: "wall" },
      { id: "da", from: "d", to: "a", kind: "wall" },
    ],
    spaces: [{ id: "room", kind: "western", boundary: ["a", "b", "c", "d"] }],
  };
  const shape = new Plane(level, "t/lv").shape("room")!;

  // A building floor's space west of that edge, whose east edge (x, 0) -> (x, 1000) bulges 200 mm east
  // (to the right).
  const neighbor = (x: number): IRegion => [
    gridRing([
      [x - 1000, 0, 0],
      [x, 0, -200],
      [x, 1000, 0],
      [x - 1000, 1000, 0],
    ]),
  ];

  it("only touches the floor's space on the other side of the same arc", () => {
    const placed = placedRegion(shape, false, 180, [5000, 1000]);
    expect(overlaps(placed, neighbor(4000))).toBe(false);
    expect(overlaps(placed, neighbor(4001))).toBe(true);
  });

  it("only touches when the unit is mirrored instead", () => {
    const placed = placedRegion(shape, true, 0, [5000, 0]);
    expect(overlaps(placed, neighbor(4000))).toBe(false);
  });
});

describe("floors and units (BLD-01, BLD-02, BLD-04, BLD-05, BLD-06, BLD-07, BLD-09, BLD-10)", () => {
  it("requires a placement on every unit of a building with floors", () => {
    const d = apartment();
    delete unit(d, 0).placement;
    unit(d, 0).floor = 2n;
    unit(d, 0).north_deg = 0n;
    expect(codes(d)).toContain("BLD-01");
  });

  it("allows the mezzanine's own elevation but not a storey's", () => {
    const d = apartment();
    const levels = at(d, "buildings", 0, "unit_types", 0).levels as Obj[];
    expect(Object.hasOwn(levels[1]!, "elevation_mm")).toBe(true);
    levels[0]!.elevation_mm = 0n;
    expect(codes(d)).toEqual(["BLD-05"]);
  });

  it("allows total_units equal to the units written, and not one less", () => {
    const d = apartment();
    at(d, "buildings", 0).total_units = 3n;
    expect(codes(d)).toEqual([]);
    at(d, "buildings", 0).total_units = 2n;
    expect(codes(d)).toEqual(["BLD-09"]);
  });

  it("allows floor numbers up to floors_above and down to -floors_below", () => {
    const d = apartment();
    bf2(d).number = 3n;
    expect(codes(d)).toContain("BLD-10");
    at(d, "buildings", 0).floors_above = 3n;
    expect(codes(d)).not.toContain("BLD-10");
    bf2(d).number = -1n;
    expect(codes(d)).toContain("BLD-10");
    at(d, "buildings", 0).floors_below = 1n;
    expect(codes(d)).not.toContain("BLD-10");
  });
});

// example-cottage: one unit (0..7280, 0..4550) placed at (3500, 4000) on a 15000 x 14000 site, so its
// north-east corner is at (10780, 8550); one roof plane r1..r4 (-455..7735, -1055..5005).
const cottage = () => doc("example-cottage");
const site = (d: Obj) => d.site as Obj;

describe("the site (SITE-03, SITE-04, SPEC 4.7, 8.2)", () => {
  // The site's north-east corner is cut by the line 2x + y = c (c odd, so the cut meets y = 13999).
  const cut = (c: number) => [pt(0, 0), pt(15000, 0), pt(15000, c - 30000), pt((c - 13999) / 2, 13999), pt(0, 14000)];

  it("accepts a building whose corner lies on the site boundary", () => {
    const d = cottage();
    site(d).boundary = cut(2 * 10780 + 8550 + 1);
    expect(codes(d)).toEqual([]);
  });

  it("reports a building corner 0.45 mm outside the site (no tolerance)", () => {
    const d = cottage();
    site(d).boundary = cut(2 * 10780 + 8550 - 1);
    expect(codes(d)).toEqual(["SITE-04"]);
  });

  it("accepts parking along the site boundary and reports parking 1 mm outside", () => {
    const d = cottage();
    const parking = (site(d).parking as Obj[])[0]!;
    parking.boundary = [pt(0, 0), pt(3000, 0), pt(3000, 2500), pt(0, 2500)];
    expect(codes(d)).toEqual([]);
    parking.boundary = [pt(-1, 0), pt(3000, 0), pt(3000, 2500), pt(-1, 2500)];
    expect(codes(d)).toEqual(["SITE-03"]);
  });

  it("reports a self-intersecting site boundary", () => {
    const d = cottage();
    site(d).boundary = [pt(0, 0), pt(15000, 14000), pt(15000, 0), pt(0, 14000)];
    expect(codes(d)).toContain("SITE-03");
  });

  it("accepts a road on the last edge of the site and reports one past it", () => {
    const d = cottage();
    const road = (site(d).roads as Obj[])[0]!;
    road.boundary_edge = 3n;
    expect(codes(d)).toEqual([]);
    road.boundary_edge = 4n;
    expect(codes(d)).toEqual(["SITE-01"]);
  });
});

describe("the roof (ROOF-01, ROOF-02, SPEC 4.6, 8.2)", () => {
  const roof = (d: Obj) => at(d, "buildings", 0, "roof");
  const addPlane = (d: Obj, id: string, corners: [number, number][], height = 2800n) => {
    const nodes = roof(d).nodes as Obj;
    const names = corners.map((_, i) => `${id}_${i}`);
    corners.forEach(([x, y], i) => (nodes[names[i]!] = pt(x, y)));
    (roof(d).planes as Obj[]).push({ id, boundary: names, heights: Object.fromEntries(names.map((n) => [n, height])) });
  };

  it("accepts a plane that touches another and reports one that overlaps by 1 mm", () => {
    const touching = cottage();
    addPlane(touching, "lean_to", [[7735, -1055], [9000, -1055], [9000, 5005], [7735, 5005]]);
    expect(codes(touching)).toEqual([]);
    const overlapping = cottage();
    addPlane(overlapping, "lean_to", [[7734, -1055], [9000, -1055], [9000, 5005], [7734, 5005]]);
    expect(codes(overlapping)).toEqual(["ROOF-02"]);
  });

  it("reports planes that overlap by 0.75 mm2 (no area threshold)", () => {
    const d = cottage();
    addPlane(d, "chip", [[7734, 0], [7736, 0], [7734, 1]]);
    expect(codes(d)).toEqual(["ROOF-02"]);
  });

  it("reports heights 1 mm off the plane", () => {
    const d = cottage();
    const heights = (roof(d).planes as Obj[])[0]!.heights as Obj;
    heights.r4 = 5001n;
    expect(codes(d)).toEqual(["ROOF-01"]);
  });

  it("still checks a plane with a missing height for overlap", () => {
    const d = cottage();
    addPlane(d, "lean_to", [[7734, -1055], [9000, -1055], [9000, 5005], [7734, 5005]]);
    delete ((roof(d).planes as Obj[])[1]!.heights as Obj).lean_to_0;
    expect(codes(d)).toEqual(["ROOF-01", "ROOF-02"]);
  });

  it("reports a self-intersecting plane", () => {
    const d = cottage();
    (roof(d).planes as Obj[])[0]!.boundary = ["r1", "r3", "r2", "r4"];
    expect(codes(d)).toContain("ROOF-02");
  });
});

describe("fudosan IDs (EXT-01, SPEC 10.3)", () => {
  const ID = "1234567890123-0001";

  it("reports a site parcel and the building sharing an ID", () => {
    const d = cottage();
    site(d).external_ids = { fudosan_ids: [ID] };
    at(d, "buildings", 0).external_ids = { fudosan_id: ID };
    expect(codes(d)).toEqual(["EXT-01"]);
  });

  it("accepts an ID used once", () => {
    const d = cottage();
    site(d).external_ids = { fudosan_ids: [ID, "1234567890123-0002"] };
    expect(codes(d)).toEqual([]);
  });
});
