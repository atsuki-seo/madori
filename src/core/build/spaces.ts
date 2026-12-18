import type { DataMap } from "../evaluate/data.ts";
import { toGrid } from "../geom/arc.ts";
import { spaceAreaMm2 } from "../geom/area.ts";
import { type IPoint, type IRegion, isValidRegion } from "../geom/exact.ts";
import { type InteriorEdge, netInteriorArea } from "../geom/offset.ts";
import { joTenths } from "../num/area.ts";
import type { LevelModel, Plane, PlaneSpace } from "../validate/model.ts";
import { type BuildIssue, drv, field } from "./issues.ts";
import type { BuildRuleset } from "./ruleset.ts";

export interface CeilingHeight {
  readonly min_mm: number;
  readonly max_mm: number;
}

export interface SpaceOutput {
  readonly space: string;
  readonly level: string;
  readonly kind: string;
  readonly area_mm2: number;
  readonly area_m2: number;
  readonly jo: number;
  readonly counted_in_floor_area: boolean;
  readonly inner_area_mm2?: number | null;
  readonly floor_offset_mm: number;
  readonly ceiling_height: CeilingHeight | null;
}

export function spaceArea(plane: Plane, space: PlaneSpace): number {
  const shape = plane.shape(space.id);
  if (shape === undefined) throw new Error(`${plane.where} space ${space.id} has no shape after validation`);
  const [outer, ...holes] = shape.rings;
  return spaceAreaMm2(outer!, holes);
}

export function countedInFloorArea(space: PlaneSpace, rules: BuildRuleset): boolean {
  return space.group !== "outdoor" && space.group !== "common" && !rules.excludedFromFloorArea.has(space.kind);
}

function thickness(plane: Plane, a: string, b: string): number | undefined {
  const e = plane.edges.get(plane.edgeBetween(a, b)!)!;
  if (e.kind === "virtual") return 0;
  const t = e.kind === "wall" ? field(field(e.data, "wall") as DataMap | undefined, "thickness_mm") : undefined;
  return t === undefined ? undefined : Number(t as bigint);
}

// Consecutive corners of an offset outline coincide (each corner ends one edge and starts the next),
// and shapely's validity test ignores repeated points; the exact test does not, so they are dropped.
function outlineRegion(outlines: readonly (readonly (readonly [number, number])[])[]): IRegion {
  return outlines.map((ring) => {
    const out: IPoint[] = [];
    for (const p of ring.map(toGrid)) {
      const last = out[out.length - 1];
      if (last === undefined || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
    }
    while (out.length > 1 && out[0]![0] === out[out.length - 1]![0] && out[0]![1] === out[out.length - 1]![1]) out.pop();
    return out;
  });
}

// SPEC 9.2. An outline that is not a valid polygon (walls too thick for the space) has no net interior
// area either, as in the reference implementation (spec/tools/build.py, inner_area_mm2); 9.2 is silent.
export function innerArea(plane: Plane, space: PlaneSpace): { mm2: number } | { reason: string } {
  const rings = space.rings.map((ring) =>
    plane.ringVertices(ring).map((v, i): InteriorEdge => [v, thickness(plane, ring[i]!, ring[(i + 1) % ring.length]!)]),
  );
  const r = netInteriorArea(rings);
  if (!r.ok) {
    const ring = space.rings[r.ring]!;
    const edge = plane.edgeBetween(ring[r.edge]!, ring[(r.edge + 1) % ring.length]!)!;
    return { reason: `the wall thickness of edge ${edge} is unknown` };
  }
  if (!isValidRegion(outlineRegion(r.outlines))) {
    return { reason: "the walls are too thick for the space to have a net interior outline" };
  }
  return { mm2: r.mm2 };
}

function ceilingHeight(space: PlaneSpace, level: LevelModel): CeilingHeight | null {
  const c = field(space.data, "ceiling") as DataMap | undefined;
  const heights = field(c, "heights") as DataMap | undefined;
  const flat = field(c, "height_mm") as bigint | undefined;
  const fallback = field(level.data, "default_ceiling_height_mm") as bigint | undefined;
  let range: [bigint, bigint] | undefined;
  if (heights !== undefined) {
    const hs = Object.values(heights) as bigint[];
    range = [hs.reduce((a, b) => (b < a ? b : a)), hs.reduce((a, b) => (b > a ? b : a))];
  } else if (flat !== undefined) {
    range = [flat, flat];
  } else if (fallback !== undefined && space.kind !== "void" && space.group !== "outdoor") {
    range = [fallback, fallback];
  }
  if (range === undefined) return null;
  const offset = (field(space.data, "floor_offset_mm") as bigint | undefined) ?? 0n;
  return { min_mm: Number(range[0] - offset), max_mm: Number(range[1] - offset) };
}

export interface LevelSpaces {
  readonly spaces: SpaceOutput[];
  readonly countedMm2: number;
  readonly outdoorMm2: number;
  readonly excludedMm2: number;
  readonly innerMm2: number | undefined;
}

export function levelSpaces(unitId: string, level: LevelModel, rules: BuildRuleset, issues: BuildIssue[]): LevelSpaces {
  const plane = level.plane;
  const spaces: SpaceOutput[] = [];
  let countedMm2 = 0;
  let outdoorMm2 = 0;
  let excludedMm2 = 0;
  let innerMm2: number | undefined = 0;
  for (const s of plane.spaces.values()) {
    const area = spaceArea(plane, s);
    const counted = countedInFloorArea(s, rules);
    let inner: number | null = null;
    if (counted) {
      countedMm2 += area;
      const r = innerArea(plane, s);
      if ("mm2" in r) {
        inner = r.mm2;
        if (innerMm2 !== undefined) innerMm2 += r.mm2;
      } else {
        innerMm2 = undefined;
        issues.push(drv("DRV-01", [unitId, s.id], `${s.id}: the net interior area cannot be computed: ${r.reason}`));
      }
    } else if (s.group === "outdoor") {
      outdoorMm2 += area;
    } else {
      excludedMm2 += area;
    }
    spaces.push({
      space: s.id,
      level: level.id,
      kind: s.kind,
      area_mm2: area,
      area_m2: area / 1e6,
      jo: Number(joTenths(BigInt(area), rules.tatamiMm2)) / 10,
      counted_in_floor_area: counted,
      ...(counted ? { inner_area_mm2: inner } : {}),
      floor_offset_mm: Number((field(s.data, "floor_offset_mm") as bigint | undefined) ?? 0n),
      ceiling_height: ceilingHeight(s, level),
    });
  }
  return { spaces, countedMm2, outdoorMm2, excludedMm2, innerMm2 };
}
