import { describe, expect, it } from "vitest";
import validateAdapter, { toData } from "../scripts/adapters/validate.ts";
import type { Value, ValueObject } from "../scripts/lib/fixtures.ts";
import type { Data, DataMap } from "../src/core/evaluate/data.ts";
import { validate } from "../src/core/index.ts";
import rules from "../src/core/generated/rules.json" with { type: "json" };
import { GRID, gridRing, type Point } from "../src/core/geom/arc.ts";
import { overlaps } from "../src/core/geom/exact.ts";
import { transformPoint } from "../src/core/geom/transform.ts";
import { Plane, placeRegion, storeyNumber } from "../src/core/validate/model.ts";
import {
  actualCodes,
  codeDifference,
  expectedCodes,
  loadValidateFixture,
  onlyPrefixes,
  validateFixtures,
} from "./support/validate.ts";

const fixtures = validateFixtures();
const byName = (name: string) => fixtures.find((f) => f.id === `validate/${name}.json`)!;
const severityOf = new Map(rules.map((r) => [r.code, r.severity]));
const stageOf = new Map(rules.map((r) => [r.code, r.stage]));
const code = (sc: string) => sc.split(" ")[1]!;

describe("validation fixtures, restricted to SCH, ID, and REF (S50, S53)", () => {
  it("covers every recorded validation", () => expect(fixtures.length).toBeGreaterThanOrEqual(108));

  it.each(fixtures.map((f) => [f.id, f] as const))("%s", (_id, fixture) => {
    expect(codeDifference(fixture, onlyPrefixes(["SCH", "ID", "REF"]))).toEqual({ missing: [], extra: [] });
  });

  it("reports SCH-01 for every recorded schema violation", () => {
    const withSchema = fixtures.filter((f) => expectedCodes(f).has("error SCH-01"));
    expect(withSchema.length).toBeGreaterThanOrEqual(5);
    for (const f of withSchema) expect(actualCodes(f)).toContain("error SCH-01");
  });
});

describe("stages (S49)", () => {
  it("reports only schema codes for a document that fails the schema", () => {
    const failing = fixtures.filter((f) => expectedCodes(f).has("error SCH-01"));
    for (const f of failing) {
      expect([...actualCodes(f)].map((sc) => [f.id, stageOf.get(code(sc))])).toEqual(
        [...actualCodes(f)].map(() => [f.id, "schema"]),
      );
    }
  });

  it("hides a dangling reference that the validation stage reports once the schema passes", () => {
    const fixture = byName("case-validate-schema_stops_later_stages");
    expect(actualCodes(fixture)).toEqual(new Set(["error SCH-01"]));
    const doc = (loadValidateFixture(fixture.id.slice("validate/".length)).input as ValueObject).doc as ValueObject;
    const space = ((((doc.buildings as Value[])[0] as ValueObject).unit_types as Value[])[0] as ValueObject)
      .levels as Value[];
    delete (((space[0] as ValueObject).spaces as Value[])[0] as ValueObject).color;
    const r = validateAdapter({ doc }) as { ok: { items: Value[][] } };
    expect(r.ok.items.map((i) => i[1])).toContain("REF-01");
    expect(r.ok.items.map((i) => i[1])).not.toContain("SCH-01");
  });
});

describe("severities (S52, S79, S80)", () => {
  it.each(fixtures.map((f) => [f.id, f] as const))("%s", (_id, fixture) => {
    for (const sc of actualCodes(fixture)) {
      const [severity, c] = sc.split(" ") as [string, string];
      if (severity === "warning" && (c === "EDG-02" || c === "EQP-02")) {
        expect(expectedCodes(fixture), `${c} is a warning only in its parenthetical case`).toContain(sc);
      } else {
        expect(severity, c).toBe(severityOf.get(c));
      }
    }
  });
});

// Plane data as the schema stage leaves it: integers are bigint.
function level(nodes: Record<string, [number, number]>, edges: [string, string, string, number?][], spaces: [string, string[], string[][]?][]): DataMap {
  return {
    id: "lv",
    nodes: Object.fromEntries(Object.entries(nodes).map(([k, [x, y]]) => [k, [BigInt(x), BigInt(y)]])),
    edges: edges.map(([id, from, to, sag]) => ({
      id,
      from,
      to,
      kind: "wall",
      ...(sag === undefined ? {} : { arc: { sagitta_mm: BigInt(sag) } }),
    })),
    spaces: spaces.map(([id, boundary, holes]) => ({ id, kind: "western", boundary, ...(holes ? { holes } : {}) })),
  };
}

const SQUARE = { a: [0, 0], b: [1000, 0], c: [1000, 1000], d: [0, 1000] } as Record<string, [number, number]>;
const SQUARE_EDGES: [string, string, string][] = [
  ["ab", "a", "b"],
  ["bc", "b", "c"],
  ["cd", "c", "d"],
  ["da", "d", "a"],
];

describe("plane model (SPEC 4.2)", () => {
  it("puts a space on the same side of each edge whichever way its boundary runs", () => {
    for (const boundary of [["a", "b", "c", "d"], ["d", "c", "b", "a"]]) {
      const p = new Plane(level(SQUARE, SQUARE_EDGES, [["room", boundary]]), "t/lv");
      for (const e of ["ab", "bc", "cd", "da"]) expect(p.sides(e)).toEqual({ left: "room", right: undefined });
      expect(p.validTarget("ab", "exterior")).toBe(true);
      expect(p.shape("room")).toBeDefined();
    }
  });

  it("gives an edge between two spaces both sides, and only touching shapes across an arc (S54)", () => {
    const nodes = { ...SQUARE, e: [2000, 0], f: [2000, 1000] } as Record<string, [number, number]>;
    const edges: [string, string, string, number?][] = [
      ["ab", "a", "b"],
      ["bc", "b", "c", 200],
      ["cd", "c", "d"],
      ["da", "d", "a"],
      ["be", "b", "e"],
      ["ef", "e", "f"],
      ["fc", "f", "c"],
    ];
    const p = new Plane(level(nodes, edges, [["w", ["a", "b", "c", "d"]], ["e", ["b", "e", "f", "c"]]]), "t/lv");
    expect(p.neighbors("bc").sort()).toEqual(["e", "w"]);
    expect(p.validTarget("bc", "exterior")).toBe(false);
    expect(overlaps(p.shape("w")!.region, p.shape("e")!.region)).toBe(false);
    expect(p.length("bc")).toBeGreaterThan(1000);
  });

  it("marks a ring with a missing edge or node as unclosed and lists both", () => {
    const p = new Plane(level(SQUARE, SQUARE_EDGES.slice(0, 3), [["room", ["a", "b", "c", "d", "z"]]]), "t/lv");
    expect(p.spaces.get("room")!.status).toEqual({ kind: "unclosed", missingNodes: ["z"], gaps: [] });
    const q = new Plane(level(SQUARE, SQUARE_EDGES.slice(0, 3), [["room", ["a", "b", "c", "d"]]]), "t/lv");
    expect(q.spaces.get("room")!.status).toEqual({ kind: "unclosed", missingNodes: [], gaps: [["d", "a"]] });
    expect(q.shape("room")).toBeUndefined();
  });

  it("marks a self-intersecting outline as invalid", () => {
    const edges: [string, string, string][] = [
      ["ac", "a", "c"],
      ["cb", "c", "b"],
      ["bd", "b", "d"],
      ["da", "d", "a"],
    ];
    const p = new Plane(level(SQUARE, edges, [["room", ["a", "c", "b", "d"]]]), "t/lv");
    expect(p.spaces.get("room")!.status).toEqual({ kind: "invalid" });
  });

  it("accepts a hole inside the outline and rejects one that shares a segment with it", () => {
    const nodes = { ...SQUARE, p: [400, 400], q: [600, 400], r: [600, 600], s: [400, 600], t: [400, 0], u: [600, 0] };
    const hole: [string, string, string][] = [
      ["pq", "p", "q"],
      ["qr", "q", "r"],
      ["rs", "r", "s"],
      ["sp", "s", "p"],
    ];
    const ok = new Plane(level(nodes as never, [...SQUARE_EDGES, ...hole], [["room", ["a", "b", "c", "d"], [["p", "q", "r", "s"]]]]), "t/lv");
    expect(ok.shape("room")?.region.length).toBe(2);
    expect([...ok.holeEdges].sort()).toEqual(["pq", "qr", "rs", "sp"]);
    expect(ok.sides("pq")).toEqual({ left: undefined, right: "room" });

    const touching: [string, string, string][] = [
      ["at", "a", "t"],
      ["tu", "t", "u"],
      ["ub", "u", "b"],
      ["ur", "u", "r"],
      ["rs", "r", "s"],
      ["st", "s", "t"],
    ];
    const bad = new Plane(
      level(nodes as never, [...touching, ["bc", "b", "c"], ["cd", "c", "d"], ["da", "d", "a"]], [
        ["room", ["a", "t", "u", "b", "c", "d"], [["t", "u", "r", "s"]]],
      ]),
      "t/lv",
    );
    expect(bad.spaces.get("room")!.status).toEqual({ kind: "invalid" });
  });

  it("keeps the later of two spaces on one side and lists the conflict (GEO-06)", () => {
    const p = new Plane(level(SQUARE, SQUARE_EDGES, [["one", ["a", "b", "c", "d"]], ["two", ["a", "b", "c", "d"]]]), "t/lv");
    expect(p.sides("ab").left).toBe("two");
    expect(p.sideConflicts).toContainEqual({ edge: "ab", side: "left", first: "one", second: "two" });
  });
});

// A fixture's document as the validator receives it (integers are bigint), free to modify.
type Obj = { [key: string]: Data };

const doc = (name: string): Obj => toData((loadValidateFixture(`${name}.json`).input as ValueObject).doc!) as Obj;
const refCodes = (d: Obj) => validate(d).items.filter((i) => i.code.startsWith("REF-")).map((i) => i.code);

describe("the kind of a reference (REF-01, REF-02, SPEC 3.2)", () => {
  const withDoorEdge = (edge: string) => {
    const d = doc("example-minimal_1k");
    const level = (((d.buildings as Obj[])[0]!.unit_types as Obj[])[0]!.levels as Obj[])[0]!;
    (level.openings as Obj[]).find((o) => o.id === "door_room")!.edge = edge;
    return d;
  };

  it("reports an opening on the id of a space of the same unit type as REF-02", () => {
    expect(refCodes(withDoorEdge("kitchen"))).toEqual(["REF-02"]);
  });

  it("reports an opening on an id that names nothing as REF-01", () => {
    expect(refCodes(withDoorEdge("nowhere"))).toEqual(["REF-01"]);
  });
});

describe("placement.floor in a building with floors (REF-01, SPEC 3.2, 4.6)", () => {
  // example-apartment plus a copy of its building with every document-scope id renamed, so the second
  // building's floor bf9 exists in the document.
  const twoBuildings = () => {
    const d = doc("example-apartment");
    const rename: Record<string, string> = { bldg: "bldg9", bf2: "bf9", type_1k: "type_9", u201: "u901", u202: "u902", u203: "u903" };
    const renamed = (v: Data): Data => {
      if (typeof v === "string") return rename[v] ?? v;
      if (Array.isArray(v)) return v.map(renamed);
      if (v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renamed(x)]));
      }
      return v;
    };
    const copy = renamed((doc("example-apartment").buildings as Obj[])[0]!) as Obj;
    for (const u of copy.units as Obj[]) delete u.external_ids;
    (d.buildings as Obj[]).push(copy);
    return d;
  };
  const placeOn = (d: Obj, floor: string) => {
    (((d.buildings as Obj[])[0]!.units as Obj[])[0]!.placement as Obj).floor = floor;
    return d;
  };

  it("accepts each unit on a floor of its own building", () => expect(refCodes(twoBuildings())).toEqual([]));

  it("reports a floor that does not exist", () => expect(refCodes(placeOn(twoBuildings(), "bf0"))).toEqual(["REF-01"]));

  it("reports a floor of another building", () => expect(refCodes(placeOn(twoBuildings(), "bf9"))).toEqual(["REF-01"]));
});

describe("levels and placement (SPEC 4.6)", () => {
  it("skips floor 0 when counting storeys up from a basement", () => {
    expect([0, 1, 2].map((i) => storeyNumber(-1n, i))).toEqual([-1n, 1n, 2n]);
    expect([0, 1].map((i) => storeyNumber(2n, i))).toEqual([2n, 3n]);
    expect([0, 1].map((i) => storeyNumber(-3n, i))).toEqual([-3n, -2n]);
  });

  it("mirrors, rotates, then translates regions exactly as points are", () => {
    const ring: Point[] = [
      [0, 0],
      [3000, 0],
      [3000, 1000],
    ];
    const placed = placeRegion([gridRing(ring.map(([x, y]) => [x, y, 0] as const))], true, 90, [5000, 7000]);
    const expected = ring.map((p) => transformPoint(p, true, 90, [5000, 7000]));
    expect(placed[0]).toEqual(expected.map(([x, y]) => [BigInt(x * GRID), BigInt(y * GRID)]));
  });
});
