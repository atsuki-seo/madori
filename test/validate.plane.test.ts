import { describe, expect, it } from "vitest";
import type { DataMap } from "../src/core/evaluate/data.ts";
import rules from "../src/core/generated/rules.json" with { type: "json" };
import { buildModel, type EdgeKind } from "../src/core/validate/model.ts";
import { planeIssues } from "../src/core/validate/plane.ts";
import { actualCodes, codeDifference, expectedCodes, onlyPrefixes, validateFixtures } from "./support/validate.ts";

const fixtures = validateFixtures();
const byName = (name: string) => fixtures.find((f) => f.id === `validate/${name}.json`)!;
const PLANE = ["GEO", "ARC", "EDG"];
const planeCodes = rules.map((r) => r.code).filter((c) => PLANE.includes(c.split("-")[0]!));

describe("validation fixtures, restricted to GEO, ARC, and EDG (S53)", () => {
  it("covers every recorded validation", () => expect(fixtures.length).toBeGreaterThanOrEqual(108));

  it.each(fixtures.map((f) => [f.id, f] as const))("%s", (_id, fixture) => {
    expect(codeDifference(fixture, onlyPrefixes(PLANE))).toEqual({ missing: [], extra: [] });
  });

  it("has a fixture where the reference reports each of the 15 codes", () => {
    const expected = new Set(fixtures.flatMap((f) => [...expectedCodes(f)].map((sc) => sc.split(" ")[1]!)));
    expect(planeCodes).toHaveLength(15);
    expect(planeCodes.filter((c) => !expected.has(c))).toEqual([]);
  });
});

type XY = [number, number];
type EdgeOpts = { kind?: EdgeKind; sagitta?: number; beyond?: string };
type EdgeSpec = [id: string, from: string, to: string, opts?: EdgeOpts];
type SpaceSpec = [id: string, boundary: string[], opts?: { kind?: string; holes?: string[][] }];
interface Part {
  nodes: Record<string, XY>;
  edges: EdgeSpec[];
  spaces: SpaceSpec[];
}

// A space with nodes `<id>0`, `<id>1`, ... at the corners and walls `<id>_e0`, ... between them.
function room(id: string, corners: XY[], kind?: string, edge: EdgeOpts = {}): Part {
  const n = (k: number) => `${id}${k % corners.length}`;
  return {
    nodes: Object.fromEntries(corners.map((p, k) => [n(k), p])),
    edges: corners.map((_, k): EdgeSpec => [`${id}_e${k}`, n(k), n(k + 1), edge]),
    spaces: [[id, corners.map((_, k) => n(k)), kind === undefined ? {} : { kind }]],
  };
}

const box = (x0: number, y0: number, x1: number, y1: number): XY[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

// The plane as the schema stage leaves it: integers are bigint.
function plane(...parts: Part[]): DataMap {
  const nodes = Object.assign({}, ...parts.map((p) => p.nodes)) as Record<string, XY>;
  return {
    nodes: Object.fromEntries(Object.entries(nodes).map(([k, [x, y]]) => [k, [BigInt(x), BigInt(y)]])),
    edges: parts
      .flatMap((p) => p.edges)
      .map(([id, from, to, o = {}]) => ({
        id,
        from,
        to,
        kind: o.kind ?? "wall",
        ...((o.kind ?? "wall") === "wall"
          ? { wall: { thickness_mm: 120n, ...(o.beyond === undefined ? {} : { beyond: o.beyond }) } }
          : {}),
        ...(o.sagitta === undefined ? {} : { arc: { sagitta_mm: BigInt(o.sagitta) } }),
      })),
    spaces: parts
      .flatMap((p) => p.spaces)
      .map(([id, boundary, o = {}]) => ({
        id,
        kind: o.kind ?? "western",
        boundary,
        ...(o.holes === undefined ? {} : { holes: o.holes }),
      })),
  };
}

interface Where {
  levelKind?: "storey" | "mezzanine";
  // The building has one floor, and the plane is the unit level ("unit") or that floor ("floor").
  floors?: "unit" | "floor";
}

function codesOf(p: DataMap, w: Where = {}): Set<string> {
  const onFloor = w.floors === "floor";
  const level = { id: "lv", kind: w.levelKind ?? "storey", order: 0n, ...(onFloor ? plane() : p) };
  const floor = { id: "f1", number: 1n, elevation_mm: 0n, ...(onFloor ? p : plane()) };
  const floors = w.floors === undefined ? {} : { floors: [floor] };
  const doc = { buildings: [{ id: "b", ...floors, unit_types: [{ id: "t", levels: [level] }], units: [] }] };
  return new Set(planeIssues(buildModel(doc)).map((i) => `${i.severity} ${i.code}`));
}

// Without the S79 warning, which every one-sided wall of a storey gives.
const geometry = (p: DataMap) => new Set([...codesOf(p)].filter((c) => c !== "warning EDG-02"));

const withBeyond = (p: Part): Part => ({
  ...p,
  edges: p.edges.map(([id, a, b, o]): EdgeSpec => [id, a, b, { ...o, beyond: "outdoor" }]),
});

describe("unknown beyond of a one-sided wall (S79)", () => {
  it("warns in the house example", () => {
    const house = actualCodes(byName("example-house"));
    expect(house).toContain("warning EDG-02");
    expect(house).not.toContain("error EDG-02");
  });

  it("warns for a one-sided wall of a storey without beyond, and not once beyond is given", () => {
    expect(codesOf(plane(room("r", box(0, 0, 3000, 3000))))).toEqual(new Set(["warning EDG-02"]));
    expect(codesOf(plane(withBeyond(room("r", box(0, 0, 3000, 3000)))))).toEqual(new Set());
  });

  it("does not warn on a mezzanine, in a building with floors, or on a building floor", () => {
    const unit = plane(room("r", box(0, 0, 3000, 3000)));
    expect(codesOf(unit, { levelKind: "mezzanine" })).toEqual(new Set());
    expect(codesOf(unit, { floors: "unit" })).toEqual(new Set());
    expect(codesOf(plane(room("r", box(0, 0, 3000, 3000), "common_hall")), { floors: "floor" })).toEqual(new Set());
  });

  it("does not warn on the outline of a hole", () => {
    expect(codesOf(withColumn())).toEqual(new Set());
  });

  it("is an error to give beyond on a wall with spaces on both sides", () => {
    expect(codesOf(plane(pair({ mid: { beyond: "outdoor" }, outer: { beyond: "outdoor" } })))).toEqual(
      new Set(["error EDG-02"]),
    );
  });
});

// A room with known walls around a 200 mm column, a hole of the room.
function withColumn(column: EdgeOpts = {}): DataMap {
  const outer = withBeyond(room("r", box(0, 0, 3000, 3000)));
  const c = room("c", box(1000, 1000, 1200, 1200), undefined, column);
  outer.spaces = [["r", ["r0", "r1", "r2", "r3"], { holes: [["c0", "c1", "c2", "c3"]] }]];
  return plane(outer, { ...c, spaces: [] });
}

// Two 1000 mm squares, `a` on the left and `b` on the right, sharing the edge `mid`.
function pair(o: { a?: string; b?: string; mid?: EdgeOpts; outer?: EdgeOpts } = {}): Part {
  const w = o.outer ?? {};
  return {
    nodes: { p0: [0, 0], p1: [1000, 0], p2: [2000, 0], p3: [2000, 1000], p4: [1000, 1000], p5: [0, 1000] },
    edges: [
      ["e01", "p0", "p1", w],
      ["e12", "p1", "p2", w],
      ["e23", "p2", "p3", w],
      ["e34", "p3", "p4", w],
      ["e45", "p4", "p5", w],
      ["e50", "p5", "p0", w],
      ["mid", "p1", "p4", o.mid ?? {}],
    ],
    spaces: [
      ["a", ["p0", "p1", "p4", "p5"], o.a === undefined ? {} : { kind: o.a }],
      ["b", ["p1", "p2", "p3", "p4"], o.b === undefined ? {} : { kind: o.b }],
    ],
  };
}

const lone = (id: string, from: XY, to: XY, opts: EdgeOpts = {}): Part => ({
  nodes: { [`${id}0`]: from, [`${id}1`]: to },
  edges: [[id, `${id}0`, `${id}1`, opts]],
  spaces: [],
});

// A room under an arc wall from (0, 0) to (1000, 0) that bulges 150 mm up, to y = 150 at x = 500.
const UNDER_ARC: Part = {
  nodes: { a0: [0, 0], a1: [1000, 0], a2: [1000, -1000], a3: [0, -1000] },
  edges: [
    ["arc", "a0", "a1", { sagitta: 150 }],
    ["a_e1", "a1", "a2"],
    ["a_e2", "a2", "a3"],
    ["a_e3", "a3", "a0"],
  ],
  spaces: [["a", ["a0", "a1", "a2", "a3"]]],
};

describe("exact plane geometry (SPEC 8.2)", () => {
  it("does not count rooms sharing an edge as overlapping (S54)", () => {
    expect(geometry(plane(pair()))).toEqual(new Set());
  });

  it("counts rooms 1 mm into each other as overlapping (S54)", () => {
    expect(geometry(plane(room("a", box(0, 0, 1000, 1000)), room("b", box(999, 0, 2000, 1000))))).toContain(
      "error GEO-07",
    );
  });

  it("counts an overlap of 0.5 mm2, which the reference implementation's 1 mm2 threshold misses (S54)", () => {
    const sliver = room("s", [
      [999, 500],
      [1001, 499],
      [1001, 501],
    ]);
    expect(geometry(plane(room("a", box(0, 0, 1000, 1000)), sliver))).toContain("error GEO-07");
  });

  it("finds a corner 1 mm inside an arc wall, within the 0.5 mm approximation (S55)", () => {
    const tip = (y: number) =>
      room("t", [
        [500, y],
        [520, 200],
        [480, 200],
      ]);
    const inside = geometry(plane(UNDER_ARC, tip(149)));
    expect(inside).toContain("error GEO-07");
    expect(inside).toContain("error GEO-04");
    expect(geometry(plane(UNDER_ARC, tip(151)))).toEqual(new Set());
  });

  it("does not count the rooms on both sides of an arc wall as overlapping (S54, S55)", () => {
    const over: Part = {
      nodes: { c2: [1000, 1000], c3: [0, 1000] },
      edges: [
        ["c_e1", "a1", "c2"],
        ["c_e2", "c2", "c3"],
        ["c_e3", "c3", "a0"],
      ],
      spaces: [["c", ["a0", "a1", "c2", "c3"]]],
    };
    expect(geometry(plane(UNDER_ARC, over))).toEqual(new Set());
  });

  it("reports a node in the middle of an edge (GEO-03)", () => {
    const t = lone("t", [1000, 0], [1000, 500]);
    expect(geometry(plane(room("r", box(0, 0, 2000, 1000)), t))).toEqual(
      new Set(["error GEO-03", "error GEO-04", "warning GEO-08"]),
    );
  });

  it("does not report a node 0.4999998 mm off an edge, inside the reference implementation's 0.5 mm (GEO-03)", () => {
    const slanted = room("r", [
      [0, 0],
      [1000, 1],
      [1000, 1000],
      [0, 1000],
    ]);
    expect(geometry(plane(slanted, lone("x", [500, 0], [500, -1000])))).toEqual(new Set(["warning GEO-08"]));
  });

  it("reports edges that cross or run along each other, but not edges that meet at a node (GEO-04)", () => {
    const cross = plane(lone("p", [0, 0], [1000, 1000]), lone("q", [0, 1000], [1000, 0]));
    expect(geometry(cross)).toEqual(new Set(["error GEO-04", "warning GEO-08"]));
    const along = plane(lone("p", [0, 0], [1000, 0]), lone("q", [500, 0], [1500, 0]));
    expect(geometry(along)).toContain("error GEO-04");
    const meet: Part = {
      nodes: { a: [0, 0], b: [1000, 0], c: [1000, 1000] },
      edges: [
        ["ab", "a", "b"],
        ["bc", "b", "c"],
      ],
      spaces: [],
    };
    expect(geometry(plane(meet))).toEqual(new Set(["warning GEO-08"]));
  });

  it("allows arcs up to a semicircle, exactly (ARC-01)", () => {
    const arc = (to: XY, sagitta: number) => geometry(plane(lone("e", [0, 0], to, { sagitta })));
    expect(arc([1000, 0], 500)).toEqual(new Set(["warning GEO-08"]));
    expect(arc([1000, 0], 501)).toContain("error ARC-01");
    expect(arc([1000, 0], -501)).toContain("error ARC-01");
    // The chord is 1414.2 mm.
    expect(arc([1000, 1000], 707)).toEqual(new Set(["warning GEO-08"]));
    expect(arc([1000, 1000], 708)).toContain("error ARC-01");
  });
});

describe("edge kinds (SPEC 4.2)", () => {
  it("needs a space on both sides of a virtual boundary of a unit, but not of a building floor (EDG-01, BLD-08)", () => {
    const hall = plane(room("r", box(0, 0, 3000, 3000), "common_hall", { kind: "virtual" }));
    expect(codesOf(hall, { floors: "floor" })).toEqual(new Set());
    const western = plane(room("r", box(0, 0, 3000, 3000), undefined, { kind: "virtual" }));
    expect(codesOf(western)).toEqual(new Set(["error EDG-01"]));
  });

  it("separates indoors from outdoor space by a wall, not a virtual boundary (EDG-05)", () => {
    const outer = { beyond: "outdoor" };
    // The balcony's other walls touch only outdoor space (EDG-03).
    expect(codesOf(plane(pair({ b: "balcony", mid: { kind: "virtual" }, outer })))).toEqual(
      new Set(["error EDG-05", "warning EDG-03"]),
    );
    expect(codesOf(plane(pair({ a: "terrace", b: "balcony", mid: { kind: "virtual" }, outer })))).toEqual(
      new Set(["warning EDG-03"]),
    );
  });

  it("allows a railing next to an outdoor space only, and warns on a wall touching only outdoor space (EDG-04, EDG-03)", () => {
    expect(codesOf(plane(room("r", box(0, 0, 3000, 3000), "balcony", { kind: "railing" })))).toEqual(new Set());
    expect(codesOf(plane(room("r", box(0, 0, 3000, 3000), "western", { kind: "railing" })))).toEqual(
      new Set(["error EDG-04"]),
    );
    expect(codesOf(plane(withBeyond(room("r", box(0, 0, 3000, 3000), "balcony"))))).toEqual(
      new Set(["warning EDG-03"]),
    );
  });

  it("makes the outline of a hole a wall (EDG-06)", () => {
    expect(codesOf(withColumn({ kind: "railing" }))).toEqual(new Set(["error EDG-06", "error EDG-04"]));
  });
});
