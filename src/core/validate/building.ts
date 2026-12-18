// BLD-01 to BLD-10, ROOF-01 to ROOF-03 (SPEC 4.6).
//
// Contract: `buildingIssues(model)` returns the issues of these codes only. A unit whose type is not one
// of the building's unit types (`unitTypeOf`) is REF-01/REF-02 (ids.ts) and gets no placement check; a
// placement on a floor the building lacks is REF-01 and gets no footprint check. Footprints are the
// storeys' space shapes placed on floor `storeyNumber(base, i)` by `placedRegion`; BLD-03 and BLD-08 use
// only spaces with a shape. BLD-04 and BLD-06 cover every plane (building floors and unit levels).
// Roof planes with a missing node are REF-03 and get no other check; ROOF-01 and ROOF-02 are decided
// independently (a plane with wrong heights is still checked for overlap). Exact predicates only
// (SPEC 8.2, D8).

import type { DataMap } from "../evaluate/data.ts";
import { gridEdgePoints, gridRing, type Point } from "../geom/arc.ts";
import { coveredOnLeft } from "../geom/cover.ts";
import { boxesMeet, boxOf } from "../geom/box.ts";
import { type IRegion, isValidRegion, overlaps } from "../geom/exact.ts";
import { type Rotation, transformPoint, transformSagitta } from "../geom/transform.ts";
import { type Issue, issue } from "./issue.ts";
import {
  type BuildingModel,
  type DocModel,
  type FloorModel,
  type Placement,
  placementOf,
  type RoofPlane,
  type SpaceGroup,
  type SpaceShape,
  storeyNumber,
  storeys,
  type UnitTypeModel,
  unitTypeOf,
} from "./model.ts";

export function buildingIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  for (const b of m.buildings) {
    planeContents(b, out);
    floorNumbers(b, out);
    placements(b, out);
    roofIssues(b, out);
  }
  return out;
}

const FLOOR_GROUPS: ReadonlySet<SpaceGroup> = new Set(["common", "outdoor"]);

function planeContents(b: BuildingModel, out: Issue[]): void {
  const hasFloors = b.floors !== undefined;
  for (const f of b.floors ?? []) {
    for (const s of f.plane.spaces.values()) {
      if (!FLOOR_GROUPS.has(s.group)) {
        out.push(issue("BLD-06", `${f.plane.where} space ${s.id}: a ${s.kind} belongs on a unit level`));
      }
    }
    beyondInputs(f.plane.edges.values(), f.plane.where, out);
  }
  for (const t of b.unitTypes) {
    for (const lv of t.levels) {
      for (const s of lv.plane.spaces.values()) {
        if (s.group === "common") {
          out.push(issue("BLD-06", `${lv.plane.where} space ${s.id}: a common area belongs on a building floor`));
        }
      }
      if (!hasFloors) continue;
      beyondInputs(lv.plane.edges.values(), lv.plane.where, out);
      if (lv.kind === "storey" && Object.hasOwn(lv.data, "elevation_mm")) {
        out.push(issue("BLD-05", `${lv.plane.where}: the height comes from the building floor and cannot be given`));
      }
    }
  }
}

function beyondInputs(edges: Iterable<{ id: string; data: DataMap }>, where: string, out: Issue[]): void {
  for (const e of edges) {
    const wall = e.data.wall as DataMap | undefined;
    if (wall !== undefined && Object.hasOwn(wall, "beyond")) {
      out.push(issue("BLD-04", `${where} edge ${e.id}: wall.beyond is computed from the building floors`));
    }
  }
}

function floorNumbers(b: BuildingModel, out: Issue[]): void {
  const total = b.data.total_units as bigint | undefined;
  if (total !== undefined && total < BigInt(b.units.length)) {
    out.push(issue("BLD-09", `${b.id}: total_units (${total}) is less than the ${b.units.length} units written`));
  }
  const lo = -((b.data.floors_below as bigint | undefined) ?? 0n);
  const hi = b.data.floors_above as bigint;
  const seen = new Set<bigint>();
  for (const f of b.floors ?? []) {
    if (seen.has(f.number)) out.push(issue("BLD-07", `${b.id}: floor number ${f.number} is used twice`));
    seen.add(f.number);
    if (f.number < lo || f.number > hi) {
      out.push(issue("BLD-10", `${b.id} floor ${f.id}: number ${f.number} is outside floors_below..floors_above`));
    }
  }
}

interface Footprint {
  readonly floor: bigint;
  readonly unit: number;
  readonly label: string;
  readonly region: IRegion;
}

// A space shape in unit coordinates placed in building coordinates (SPEC 4.6). The ring vertices are
// moved before the arcs are approximated, so an arc a unit shares with a building floor (or with another
// unit) gets the same polyline on both sides and they only touch (S54); moving the approximated grid
// points instead would approximate each arc from whichever endpoint was smaller before the move.
export function placedRegion(shape: SpaceShape, mirror: boolean, rotation: Rotation, origin: Point): IRegion {
  return shape.rings.map((ring) =>
    gridRing(
      ring.map(([x, y, sagitta]) => {
        const [px, py] = transformPoint([x, y], mirror, rotation, origin);
        return [px, py, transformSagitta(sagitta, mirror)] as const;
      }),
    ),
  );
}

export function storeyShapes(t: UnitTypeModel): { level: string; space: string; shape: SpaceShape }[][] {
  return storeys(t).map((lv) =>
    [...lv.plane.spaces.keys()].flatMap((space) => {
      const shape = lv.plane.shape(space);
      return shape === undefined ? [] : [{ level: lv.id, space, shape }];
    }),
  );
}

function placements(b: BuildingModel, out: Issue[]): void {
  const floors = b.floors;
  if (floors === undefined) {
    for (const u of b.units) {
      if (Object.hasOwn(u, "placement")) {
        out.push(issue("BLD-01", `unit ${u.id as string}: a placement needs building floors`));
      }
    }
    return;
  }
  const byNumber = new Map<bigint, FloorModel[]>();
  for (const f of floors) byNumber.set(f.number, [...(byNumber.get(f.number) ?? []), f]);
  const footprints: Footprint[] = [];
  b.units.forEach((u, unit) => {
    const pl = placementOf(u);
    if (pl === undefined) {
      out.push(issue("BLD-01", `unit ${u.id as string}: every unit of a building with floors needs a placement`));
      return;
    }
    const t = unitTypeOf(b, u);
    const base = floors.find((f) => f.id === pl.floor);
    if (t === undefined || base === undefined) return;
    footprints.push(...unitFootprints(u, unit, t, pl, base.number, byNumber, out));
  });

  const byFloor = new Map<bigint, Footprint[]>();
  for (const fp of footprints) {
    const group = byFloor.get(fp.floor);
    if (group === undefined) byFloor.set(fp.floor, [fp]);
    else group.push(fp);
    for (const f of byNumber.get(fp.floor)!) {
      for (const s of f.plane.spaces.keys()) {
        const common = f.plane.shape(s);
        if (common !== undefined && overlaps(fp.region, common.region)) {
          out.push(issue("BLD-03", `${fp.label} overlaps ${f.plane.where} space ${s}`));
        }
      }
    }
  }
  for (const [a, c] of overlappingPairs(footprints, byFloor)) {
    out.push(issue("BLD-03", `${a.label} overlaps ${c.label} on floor ${a.floor}`));
  }

  for (const f of floors) {
    const cover = (byFloor.get(f.number) ?? []).map((fp) => fp.region);
    for (const e of f.plane.edges.values()) {
      if (e.kind !== "virtual" || e.ends === undefined || f.plane.neighbors(e.id).length !== 1) continue;
      const pts = gridEdgePoints(e.ends[0], e.ends[1], e.sagitta);
      if (f.plane.sides(e.id).left !== undefined) pts.reverse();
      if (!pts.every((p, i) => i === 0 || coveredOnLeft(pts[i - 1]!, p, cover))) {
        out.push(issue("BLD-08", `${f.plane.where} edge ${e.id}: units do not cover the open side of this virtual edge`));
      }
    }
  }
}

// Pairs come back in the order of `footprints`, so BLD-03 issues keep the order of a plain pairwise loop.
function overlappingPairs(footprints: readonly Footprint[], byFloor: ReadonlyMap<bigint, readonly Footprint[]>) {
  const index = new Map(footprints.map((fp, i) => [fp, i]));
  const found: [number, number][] = [];
  for (const group of byFloor.values()) {
    const boxed = group.flatMap((fp) => {
      const box = boxOf(fp.region);
      return box === undefined ? [] : [{ fp, box }];
    });
    boxed.sort((a, c) => (a.box.minX < c.box.minX ? -1 : a.box.minX > c.box.minX ? 1 : 0));
    boxed.forEach((a, i) => {
      for (let j = i + 1; j < boxed.length && boxed[j]!.box.minX < a.box.maxX; j++) {
        const c = boxed[j]!;
        if (a.fp.unit !== c.fp.unit && boxesMeet(a.box, c.box, true) && overlaps(a.fp.region, c.fp.region)) {
          const [x, y] = [index.get(a.fp)!, index.get(c.fp)!];
          found.push(x < y ? [x, y] : [y, x]);
        }
      }
    });
  }
  found.sort((a, c) => a[0] - c[0] || a[1] - c[1]);
  return found.map(([x, y]) => [footprints[x]!, footprints[y]!] as const);
}

function unitFootprints(
  u: DataMap,
  unit: number,
  t: UnitTypeModel,
  pl: Placement,
  base: bigint,
  byNumber: ReadonlyMap<bigint, readonly FloorModel[]>,
  out: Issue[],
): Footprint[] {
  const levels = storeys(t);
  return storeyShapes(t).flatMap((shapes, i) => {
    const floor = storeyNumber(base, i);
    if (!byNumber.has(floor)) {
      out.push(issue("BLD-02", `unit ${u.id as string} level ${levels[i]!.id}: the building has no floor ${floor}`));
      return [];
    }
    return shapes.map(({ space, shape }) => ({
      floor,
      unit,
      label: `unit ${u.id as string} space ${space}`,
      region: placedRegion(shape, pl.mirror, pl.rotation, pl.origin),
    }));
  });
}

function roofIssues(b: BuildingModel, out: Issue[]): void {
  const roof = b.roof;
  if (roof === undefined) return;
  if (b.floors === undefined && b.units.length !== 1) {
    out.push(issue("ROOF-03", `${b.id}: a building without floors can have a roof only with exactly one unit`));
  }
  const nodes = roof.data.nodes as DataMap;
  const simple: RoofPlane[] = [];
  for (const pl of roof.planes) {
    if (pl.region === undefined) continue;
    const heights = pl.data.heights as DataMap;
    const keys = new Set(Object.keys(heights));
    const boundary = new Set(pl.boundary);
    if (keys.size !== boundary.size || ![...keys].every((k) => boundary.has(k))) {
      out.push(issue("ROOF-01", `${b.id} roof plane ${pl.id}: heights must be given for exactly the boundary nodes`));
    } else if (!coplanar(pl.boundary.map((n) => [...(nodes[n] as readonly bigint[]), heights[n] as bigint]))) {
      out.push(issue("ROOF-01", `${b.id} roof plane ${pl.id}: the heights do not lie on one plane`));
    }
    if (isValidRegion(pl.region)) simple.push(pl);
    else out.push(issue("ROOF-02", `${b.id} roof plane ${pl.id}: the outline intersects itself`));
  }
  simple.forEach((a, i) => {
    for (const c of simple.slice(i + 1)) {
      if (overlaps(a.region!, c.region!)) {
        out.push(issue("ROOF-02", `${b.id} roof planes ${a.id} and ${c.id} overlap in plan`));
      }
    }
  });
}

// Points that span no plane (all on one line) are not one plane either, as in the reference
// implementation (spec/tools/geom.py, coplanar).
function coplanar(pts: readonly (readonly bigint[])[]): boolean {
  const [p0, ...rest] = pts as [readonly bigint[], ...(readonly bigint[])[]];
  const d = rest.map((p) => p.map((v, k) => v - p0[k]!));
  let normal: bigint[] | undefined;
  for (let i = 0; i < d.length && normal === undefined; i++) {
    for (let j = i + 1; j < d.length; j++) {
      const [a, c] = [d[i]!, d[j]!];
      const n = [a[1]! * c[2]! - a[2]! * c[1]!, a[2]! * c[0]! - a[0]! * c[2]!, a[0]! * c[1]! - a[1]! * c[0]!];
      if (n.some((v) => v !== 0n)) {
        normal = n;
        break;
      }
    }
  }
  return normal !== undefined && d.every((v) => v[0]! * normal[0]! + v[1]! * normal[1]! + v[2]! * normal[2]! === 0n);
}
