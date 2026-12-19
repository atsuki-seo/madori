// The plane model shared by the validator groups and the builder: the topology of every plane (unit
// levels and building floors, SPEC 4.2), the id scopes (3.2), and the level, storey, and placement
// arithmetic (4.4, 4.6).
//
// Contract:
// - `buildModel` takes a document that passed the schema stage and never fails. It builds what the
//   topology allows and records what it could not build, as the reference implementation does
//   (spec/tools/validate.py, PlaneGeo and check_plane):
//   - An edge with a missing node has no `ends` and takes no part in pairs or sides. An edge of zero
//     length is listed in `zeroLength` and also takes no part. Later edges between the same pair of nodes
//     replace earlier ones in `edgeBetween` and are listed in `duplicatePairs`.
//   - A space whose rings have a missing node or two consecutive nodes without an edge is `unclosed`;
//     the sides of its rings up to the first broken one are still assigned. A space whose rings close but
//     do not form a valid polygon is `invalid`. Only `ok` spaces have a shape.
//   - When two spaces claim the same side of an edge, the later one wins and `sideConflicts` lists both.
//   - Checks that need a space's shape skip spaces without one; a fixture or equipment placed in such a
//     space is REF-01 (ids.ts), a layout item is LAY-01. Checks that need an edge's length skip edges
//     without ends.
// - Elements with the same id in one table (ID-01) keep the first position and the last value, like a
//   Python dict built from a list.
// - Every IRegion is in grid units (mm × GRID, geom/arc.ts), so arcs approximated within 0.5 mm and
//   straight edges share one exact coordinate system (SPEC 8.2, S54, S55).

import type { Data, DataMap } from "../data/index.ts";
import { PLANE_ELEMENTS } from "../data/lists.ts";
import model from "../generated/model.json" with { type: "json" };
import { edgeLength, GRID, gridRing, type Point, type RingVertex } from "../geom/arc.ts";
import { type IPoint, type IRegion, isValidRegion, twiceSignedArea } from "../geom/exact.ts";
import { outwardNormal, type Rotation } from "../geom/transform.ts";

export type SpaceGroup =
  | "habitable"
  | "service"
  | "kitchen"
  | "storage"
  | "wet"
  | "circulation"
  | "special"
  | "outdoor"
  | "common";

const GROUP = model.vocab.space_group as Record<string, SpaceGroup>;

export type EdgeKind = "wall" | "railing" | "virtual";

interface PlaneEdge {
  readonly id: string;
  readonly data: DataMap;
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  // Positive when the arc bulges to the left of from -> to, 0 for a straight edge.
  readonly sagitta: number;
  readonly ends: readonly [from: Point, to: Point] | undefined;
}

interface Sides {
  readonly left: string | undefined;
  readonly right: string | undefined;
}

export interface SpaceShape {
  // The outer ring, then the holes. Each vertex carries the sagitta of the edge to the next vertex,
  // signed for the ring's direction of travel (geom/area.ts, geom/offset.ts).
  readonly rings: readonly (readonly RingVertex[])[];
  readonly region: IRegion;
}

type SpaceStatus =
  | {
      readonly kind: "unclosed";
      readonly missingNodes: readonly string[];
      readonly gaps: readonly (readonly [string, string])[];
    }
  | { readonly kind: "invalid" }
  | { readonly kind: "ok"; readonly shape: SpaceShape };

export interface PlaneSpace {
  readonly id: string;
  readonly data: DataMap;
  readonly kind: string;
  readonly group: SpaceGroup;
  // The boundary, then the holes, as node ids.
  readonly rings: readonly (readonly string[])[];
  readonly status: SpaceStatus;
}

interface SideConflict {
  readonly edge: string;
  readonly side: "left" | "right";
  readonly first: string;
  readonly second: string;
}

type MutableSides = { left: string | undefined; right: string | undefined };

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

function field(d: DataMap, key: string): Data | undefined {
  return Object.hasOwn(d, key) ? d[key] : undefined;
}

function list(d: DataMap, key: string): readonly DataMap[] {
  return (field(d, key) ?? []) as readonly DataMap[];
}

function point(d: Data | undefined): Point {
  const [x, y] = d as readonly [bigint, bigint];
  return [Number(x), Number(y)];
}

export class Plane {
  readonly nodes: ReadonlyMap<string, Point>;
  readonly edges: ReadonlyMap<string, PlaneEdge>;
  readonly spaces: ReadonlyMap<string, PlaneSpace>;
  readonly zeroLength: readonly string[];
  readonly duplicatePairs: readonly (readonly [first: string, second: string])[];
  readonly sideConflicts: readonly SideConflict[];
  readonly holeEdges: ReadonlySet<string>;
  // Openings on each existing edge, by increasing offset_mm.
  readonly openingsByEdge: ReadonlyMap<string, readonly DataMap[]>;
  private readonly pairs = new Map<string, string>();
  private readonly sideTable = new Map<string, MutableSides>();

  constructor(
    // The level or building floor.
    readonly data: DataMap,
    // A label for messages, such as "type_a/f1".
    readonly where: string,
  ) {
    const nodes = new Map<string, Point>();
    for (const [id, p] of Object.entries(field(data, "nodes") as DataMap)) nodes.set(id, point(p));
    this.nodes = nodes;

    const edges = new Map<string, PlaneEdge>();
    for (const e of list(data, "edges")) {
      const from = e.from as string;
      const to = e.to as string;
      const p = nodes.get(from);
      const q = nodes.get(to);
      const arc = field(e, "arc") as DataMap | undefined;
      edges.set(e.id as string, {
        id: e.id as string,
        data: e,
        from,
        to,
        kind: e.kind as EdgeKind,
        sagitta: arc === undefined ? 0 : Number(arc.sagitta_mm as bigint),
        ends: p === undefined || q === undefined ? undefined : [p, q],
      });
    }
    this.edges = edges;

    const zeroLength: string[] = [];
    const duplicatePairs: [string, string][] = [];
    for (const e of edges.values()) {
      if (e.ends === undefined) continue;
      if (e.ends[0][0] === e.ends[1][0] && e.ends[0][1] === e.ends[1][1]) {
        zeroLength.push(e.id);
        continue;
      }
      const key = pairKey(e.from, e.to);
      const prev = this.pairs.get(key);
      if (prev !== undefined) duplicatePairs.push([prev, e.id]);
      this.pairs.set(key, e.id);
    }
    this.zeroLength = zeroLength;
    this.duplicatePairs = duplicatePairs;

    const spaceData = new Map<string, DataMap>();
    for (const s of list(data, "spaces")) spaceData.set(s.id as string, s);
    const spaces = new Map<string, PlaneSpace>();
    const conflicts: SideConflict[] = [];
    const holeEdges = new Set<string>();
    for (const s of spaceData.values()) {
      const rings = [s.boundary as readonly string[], ...(list(s, "holes") as unknown as (readonly string[])[])];
      spaces.set(s.id as string, {
        id: s.id as string,
        data: s,
        kind: s.kind as string,
        group: GROUP[s.kind as string]!,
        rings,
        status: this.trace(s.id as string, rings, conflicts, holeEdges),
      });
    }
    this.spaces = spaces;
    this.sideConflicts = conflicts;
    this.holeEdges = holeEdges;

    const byEdge = new Map<string, DataMap[]>();
    for (const o of list(data, "openings")) {
      const edge = o.edge as string;
      if (!edges.has(edge)) continue;
      const on = byEdge.get(edge) ?? [];
      on.push(o);
      byEdge.set(edge, on);
    }
    for (const on of byEdge.values()) {
      on.sort((a, b) => {
        const d = (a.offset_mm as bigint) - (b.offset_mm as bigint);
        return d < 0n ? -1 : d > 0n ? 1 : 0;
      });
    }
    this.openingsByEdge = byEdge;
  }

  // Walks the rings of one space, assigning it to a side of each edge (SPEC 4.2), and decides its shape.
  private trace(
    spaceId: string,
    rings: readonly (readonly string[])[],
    conflicts: SideConflict[],
    holeEdges: Set<string>,
  ): SpaceStatus {
    const missingNodes: string[] = [];
    const gaps: [string, string][] = [];
    const shapeRings: RingVertex[][] = [];
    rings.forEach((ring, r) => {
      const missing = ring.filter((n) => !this.nodes.has(n));
      if (missing.length > 0) {
        missingNodes.push(...missing);
        return;
      }
      const steps = ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const);
      for (const [a, b] of steps) if (this.edgeBetween(a, b) === undefined) gaps.push([a, b]);
      if (missingNodes.length > 0 || gaps.length > 0) return;
      const vertices = this.ringVertices(ring);
      shapeRings.push(vertices);
      const ccw = twiceSignedArea(gridRing(vertices)) > 0n;
      const interiorLeft = r === 0 ? ccw : !ccw;
      for (const [a, b] of steps) {
        const eid = this.edgeBetween(a, b)!;
        if (r > 0) holeEdges.add(eid);
        const side = interiorLeft === (this.edges.get(eid)!.from === a) ? "left" : "right";
        const sides = this.sideTable.get(eid) ?? { left: undefined, right: undefined };
        const first = sides[side];
        if (first !== undefined) conflicts.push({ edge: eid, side, first, second: spaceId });
        sides[side] = spaceId;
        this.sideTable.set(eid, sides);
      }
    });
    if (missingNodes.length > 0 || gaps.length > 0) return { kind: "unclosed", missingNodes, gaps };
    const region = shapeRings.map(gridRing);
    if (!isValidRegion(region)) return { kind: "invalid" };
    return { kind: "ok", shape: { rings: shapeRings, region } };
  }

  // The edge joining two nodes in either direction.
  edgeBetween(a: string, b: string): string | undefined {
    return this.pairs.get(pairKey(a, b));
  }

  // A ring of node ids as vertices, each with the sagitta of the edge to the next node signed for the
  // direction of travel. Consecutive nodes without an edge are joined straight.
  ringVertices(ring: readonly string[]): RingVertex[] {
    return ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const eid = this.edgeBetween(a, b);
      const e = eid === undefined ? undefined : this.edges.get(eid)!;
      const sagitta = e === undefined ? 0 : e.from === a ? e.sagitta : -e.sagitta;
      const [x, y] = this.nodes.get(a)!;
      return [x, y, sagitta] as const;
    });
  }

  sides(edgeId: string): Sides {
    return this.sideTable.get(edgeId) ?? { left: undefined, right: undefined };
  }

  // The spaces on either side of an edge, without the missing ones.
  neighbors(edgeId: string): string[] {
    const { left, right } = this.sides(edgeId);
    return [left, right].filter((s) => s !== undefined);
  }

  // Whether `target` names a space next to the edge, or `exterior` when one side has no space (OPN-04,
  // EQP-01).
  validTarget(edgeId: string, target: string): boolean {
    const { left, right } = this.sides(edgeId);
    if (target === left || target === right) return true;
    return target === "exterior" && (left === undefined || right === undefined);
  }

  shape(spaceId: string): SpaceShape | undefined {
    const status = this.spaces.get(spaceId)?.status;
    return status?.kind === "ok" ? status.shape : undefined;
  }

  // Length in mm along the edge (arc length for arcs), in double precision.
  length(edgeId: string): number | undefined {
    const e = this.edges.get(edgeId);
    if (e?.ends === undefined) return undefined;
    return edgeLength(e.ends[0], e.ends[1], e.sagitta);
  }

  // The point at arc length s from `from`, and the unit normal pointing away from `spaceId`.
  outward(edgeId: string, spaceId: string, s: number): [Point, Point] | undefined {
    const e = this.edges.get(edgeId);
    if (e?.ends === undefined) return undefined;
    return outwardNormal(e.ends[0], e.ends[1], e.sagitta, s, this.sides(edgeId).left === spaceId);
  }
}

const ELEMENT_KINDS = [
  "site",
  "parking",
  "building",
  "roof_plane",
  "unit",
  "building_floor",
  "unit_type",
  "level",
  "edge",
  "space",
  "opening",
  "fixture",
  "equipment",
  "circuit",
  "layout",
  "layout_item",
] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];

const isElementKind = (kind: string): kind is ElementKind => (ELEMENT_KINDS as readonly string[]).includes(kind);

// The level's element arrays and their kinds come from the schemas (evaluator-dedupe S5), so a kind
// validation does not know stops the module from loading rather than passing as an ElementKind.
const PLANE_KINDS = PLANE_ELEMENTS.map(({ list, kind }) => {
  if (!isElementKind(kind)) throw new Error(`the schemas give the level array ${list} the element kind ${kind}, which validation does not know`);
  return { list, kind };
});

interface IdEntry {
  readonly id: string;
  readonly kind: ElementKind;
  readonly data: DataMap;
}

// One id scope of SPEC 3.2: the document, one unit type, or one building floor. `entries` holds every
// element with an id, in document order; `byId` the first element with each id.
export class IdScope {
  readonly entries: IdEntry[] = [];
  readonly byId = new Map<string, IdEntry>();

  constructor(
    // A label for messages, such as "unit type type_a".
    readonly name: string,
  ) {}

  add(kind: ElementKind, data: DataMap): void {
    const id = field(data, "id");
    if (typeof id !== "string") return;
    const entry = { id, kind, data };
    this.entries.push(entry);
    if (!this.byId.has(id)) this.byId.set(id, entry);
  }

  addPlane(plane: DataMap): void {
    for (const { list: key, kind } of PLANE_KINDS) {
      for (const el of list(plane, key)) {
        this.add(kind, el);
        if (kind === "equipment") this.addCircuits(el);
      }
    }
  }

  addCircuits(equipment: DataMap): void {
    const spec = field(equipment, "spec") as DataMap | undefined;
    for (const c of spec === undefined ? [] : list(spec, "circuits")) this.add("circuit", c);
  }
}


type LevelKind = "storey" | "mezzanine";

export interface LevelModel {
  readonly id: string;
  readonly data: DataMap;
  readonly kind: LevelKind;
  readonly order: bigint;
  readonly plane: Plane;
}

export interface UnitTypeModel {
  readonly id: string;
  readonly data: DataMap;
  // In document order.
  readonly levels: readonly LevelModel[];
  readonly ids: IdScope;
}

export interface FloorModel {
  readonly id: string;
  readonly data: DataMap;
  readonly number: bigint;
  readonly plane: Plane;
  readonly ids: IdScope;
}

export interface RoofPlane {
  readonly id: string;
  readonly data: DataMap;
  readonly boundary: readonly string[];
  readonly missingNodes: readonly string[];
  // Undefined when a boundary node is missing. Not checked for validity (ROOF-02).
  readonly region: IRegion | undefined;
}

interface RoofModel {
  readonly data: DataMap;
  readonly nodes: ReadonlyMap<string, Point>;
  readonly planes: readonly RoofPlane[];
}

export interface BuildingModel {
  readonly id: string;
  readonly data: DataMap;
  // Undefined when the building has no `floors` (SPEC 4.6: placement and computed values differ).
  readonly floors: readonly FloorModel[] | undefined;
  readonly unitTypes: readonly UnitTypeModel[];
  readonly units: readonly DataMap[];
  readonly roof: RoofModel | undefined;
}

export interface DocModel {
  readonly doc: DataMap;
  readonly buildings: readonly BuildingModel[];
  readonly ids: IdScope;
}

export function buildModel(doc: DataMap): DocModel {
  const ids = new IdScope("document");
  const site = field(doc, "site") as DataMap | undefined;
  if (site !== undefined) {
    ids.add("site", site);
    for (const pk of list(site, "parking")) ids.add("parking", pk);
  }
  const buildings = list(doc, "buildings").map((b): BuildingModel => {
    ids.add("building", b);
    const roofData = field(b, "roof") as DataMap | undefined;
    for (const pl of roofData === undefined ? [] : list(roofData, "planes")) ids.add("roof_plane", pl);
    const units = list(b, "units");
    for (const u of units) ids.add("unit", u);
    const floors =
      field(b, "floors") === undefined
        ? undefined
        : list(b, "floors").map((f): FloorModel => {
            ids.add("building_floor", f);
            const scope = new IdScope(`building floor ${f.id as string}`);
            scope.addPlane(f);
            return {
              id: f.id as string,
              data: f,
              number: f.number as bigint,
              plane: new Plane(f, `${b.id as string}/${f.id as string}`),
              ids: scope,
            };
          });
    const unitTypes = list(b, "unit_types").map((t): UnitTypeModel => {
      ids.add("unit_type", t);
      const scope = new IdScope(`unit type ${t.id as string}`);
      for (const q of list(t, "equipment")) {
        scope.add("equipment", q);
        scope.addCircuits(q);
      }
      for (const lay of list(t, "layouts")) {
        scope.add("layout", lay);
        for (const it of list(lay, "items")) scope.add("layout_item", it);
      }
      const levels = list(t, "levels").map((lv): LevelModel => {
        scope.add("level", lv);
        scope.addPlane(lv);
        return {
          id: lv.id as string,
          data: lv,
          kind: lv.kind as LevelKind,
          order: lv.order as bigint,
          plane: new Plane(lv, `${t.id as string}/${lv.id as string}`),
        };
      });
      return { id: t.id as string, data: t, levels, ids: scope };
    });
    return {
      id: b.id as string,
      data: b,
      floors,
      unitTypes,
      units,
      roof: roofData === undefined ? undefined : roofModel(roofData),
    };
  });
  return { doc, buildings, ids };
}

function roofModel(roof: DataMap): RoofModel {
  const nodes = new Map<string, Point>();
  for (const [id, p] of Object.entries(field(roof, "nodes") as DataMap)) nodes.set(id, point(p));
  const planes = list(roof, "planes").map((pl): RoofPlane => {
    const boundary = pl.boundary as readonly string[];
    const missingNodes = boundary.filter((n) => !nodes.has(n));
    return {
      id: pl.id as string,
      data: pl,
      boundary,
      missingNodes,
      region:
        missingNodes.length > 0 ? undefined : [gridRing(boundary.map((n) => [...nodes.get(n)!, 0] as const))],
    };
  });
  return { data: roof, nodes, planes };
}

// The levels by `order`, ties in document order.
export function levelsByOrder(t: UnitTypeModel): LevelModel[] {
  return [...t.levels].sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

// The storeys (levels counted as floors, SPEC 4.4) from the bottom up.
export function storeys(t: UnitTypeModel): LevelModel[] {
  return levelsByOrder(t).filter((lv) => lv.kind === "storey");
}

// The floor number of the i-th storey (from 0) of a unit whose lowest storey is on floor `base`. There
// is no floor 0 (SPEC 4.6).
export function storeyNumber(base: bigint, i: number): bigint {
  const n = base + BigInt(i);
  return base < 0n && n >= 0n ? n + 1n : n;
}

// The unit type of a unit, among the building's own unit types.
export function unitTypeOf(b: BuildingModel, unit: DataMap): UnitTypeModel | undefined {
  return b.unitTypes.find((t) => t.id === unit.type);
}

export interface Placement {
  readonly floor: string;
  readonly origin: Point;
  readonly rotation: Rotation;
  readonly mirror: boolean;
}

// A unit's placement on a building floor (SPEC 4.6), with its `mirror`.
export function placementOf(unit: DataMap): Placement | undefined {
  const pl = field(unit, "placement") as DataMap | undefined;
  if (pl === undefined) return undefined;
  return {
    floor: pl.floor as string,
    origin: point(pl.origin),
    rotation: Number(pl.rotation_deg as bigint) as Rotation,
    mirror: unit.mirror === true,
  };
}

// A region in unit coordinates moved into building coordinates: mirror (x -> -x), rotate
// counter-clockwise, then translate by `origin` in mm (SPEC 4.6). Exact, in grid units.
export function placeRegion(region: IRegion, mirror: boolean, rotation: Rotation, origin: Point): IRegion {
  const ox = BigInt(origin[0]) * BigInt(GRID);
  const oy = BigInt(origin[1]) * BigInt(GRID);
  return region.map((ring) =>
    ring.map(([x0, y0]): IPoint => {
      let x = mirror ? -x0 : x0;
      let y = y0;
      for (let i = 0; i < rotation / 90; i++) [x, y] = [-y, x];
      return [x + ox, y + oy];
    }),
  );
}
