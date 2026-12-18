import type { DataMap } from "../evaluate/data.ts";
import { type Point, toGrid } from "../geom/arc.ts";
import { boxIndex, boxOf, type PointQuery } from "../geom/box.ts";
import { type IRegion, locatePoint } from "../geom/exact.ts";
import { roundHalfUp } from "../geom/float.ts";
import { transformPoint } from "../geom/transform.ts";
import { placedRegion, storeyShapes } from "../validate/building.ts";
import {
  type BuildingModel,
  type LevelModel,
  type Placement,
  placementOf,
  storeyNumber,
  unitTypeOf,
} from "../validate/model.ts";
import { field } from "./issues.ts";
import type { BuildRuleset } from "./ruleset.ts";

export type Beyond = "outdoor" | "other_unit" | "common_area";

export interface BeyondOutput {
  readonly edge: string;
  readonly level: string;
  readonly value: Beyond | null;
  readonly source: "derived" | "input";
}

export interface Exposure {
  readonly bearing_deg: number;
  readonly length_mm: number;
}

export type CornerOutput =
  | { readonly value: boolean; readonly source: "derived"; readonly exposures: readonly Exposure[] }
  | { readonly value: boolean | null; readonly source: "input" };

interface UnitRegion {
  readonly unit: number;
  readonly region: IRegion;
}

export interface Surroundings {
  readonly units: ReadonlyMap<bigint, PointQuery<UnitRegion>>;
  readonly common: ReadonlyMap<bigint, PointQuery<IRegion>>;
}

export function surroundings(b: BuildingModel): Surroundings {
  const floors = b.floors ?? [];
  const units = new Map<bigint, UnitRegion[]>();
  b.units.forEach((u, unit) => {
    const pl = placementOf(u)!;
    const t = unitTypeOf(b, u)!;
    const base = floors.find((f) => f.id === pl.floor)!.number;
    storeyShapes(t).forEach((shapes, i) => {
      const n = storeyNumber(base, i);
      const on = units.get(n) ?? [];
      for (const { shape } of shapes) on.push({ unit, region: placedRegion(shape, pl.mirror, pl.rotation, pl.origin) });
      units.set(n, on);
    });
  });
  // SPEC 9.6 names the common area of the building floor; the reference implementation tests every space
  // of the floor, and only the outer ring of other units' spaces. Both differences need an outdoor space
  // on a building floor or a point in a hole, which no fixture has.
  const common = new Map<bigint, PointQuery<IRegion>>();
  for (const f of floors) {
    const regions = [...f.plane.spaces.values()]
      .filter((s) => s.group === "common")
      .map((s) => f.plane.shape(s.id)!.region);
    common.set(f.number, boxIndex(regions, boxOf));
  }
  const indexed = new Map([...units].map(([n, on]) => [n, boxIndex(on, (x) => boxOf(x.region))] as const));
  return { units: indexed, common };
}

export interface ExteriorFrame {
  readonly unitIndex: number;
  readonly placement: Placement | undefined;
  readonly surroundings: Surroundings | undefined;
  readonly storeys: readonly { readonly level: LevelModel; readonly number: bigint }[];
  readonly trueBearing: (v: Point) => number;
}

const STEP_OUT_MM = 2;

function beyondValue(frame: ExteriorFrame, number: bigint, mid: Point, normal: Point): Beyond {
  const pl = frame.placement!;
  const s = frame.surroundings!;
  const q = toGrid(
    transformPoint([mid[0] + normal[0] * STEP_OUT_MM, mid[1] + normal[1] * STEP_OUT_MM], pl.mirror, pl.rotation, pl.origin),
  );
  const inside = (r: IRegion) => locatePoint(q, r) === "inside";
  const at = <T>(m: ReadonlyMap<bigint, PointQuery<T>>) => m.get(number)?.(q[0], q[1], 1n) ?? [];
  if (at(s.units).some((x) => x.unit !== frame.unitIndex && inside(x.region))) return "other_unit";
  if (at(s.common).some(inside)) return "common_area";
  return "outdoor";
}

export function exterior(frame: ExteriorFrame): { beyond: BeyondOutput[]; exposure: Map<number, number> } {
  const beyond: BeyondOutput[] = [];
  const exposure = new Map<number, number>();
  const expose = (normal: Point, length: number) => {
    if (frame.placement === undefined) return;
    const bin = roundHalfUp(frame.trueBearing(normal)) % 360;
    exposure.set(bin, (exposure.get(bin) ?? 0) + roundHalfUp(length));
  };
  for (const { level, number } of frame.storeys) {
    const plane = level.plane;
    for (const e of plane.edges.values()) {
      const { left, right } = plane.sides(e.id);
      const filled = [left, right].filter((x) => x !== undefined);
      if (e.kind !== "wall" || filled.length === 0 || plane.holeEdges.has(e.id)) continue;
      const groups = filled.map((x) => plane.spaces.get(x)!.group);
      const inside = filled.filter((_, i) => groups[i] !== "outdoor" && groups[i] !== "common");
      if (inside.length === 0) continue;
      const length = plane.length(e.id)!;
      const [mid, normal] = plane.outward(e.id, inside[0]!, length / 2)!;
      if (filled.length === 1) {
        const value =
          frame.placement !== undefined
            ? beyondValue(frame, number, mid, normal)
            : ((field(field(e.data, "wall") as DataMap | undefined, "beyond") as Beyond | undefined) ?? null);
        beyond.push({ edge: e.id, level: level.id, value, source: frame.placement !== undefined ? "derived" : "input" });
        if (value === "outdoor") expose(normal, length);
      } else if (inside.length === 1 && groups.includes("outdoor")) {
        expose(normal, length);
      }
    }
  }
  return { beyond, exposure };
}

const angleBetween = (a: number, c: number) => Math.min(Math.abs(a - c), 360 - Math.abs(a - c));

export function corner(exposure: ReadonlyMap<number, number>, rules: BuildRuleset): CornerOutput {
  const dirs = [...exposure].filter(([, l]) => l >= rules.cornerMinExposureMm).map(([d]) => d);
  const value = dirs.some((a) => dirs.some((c) => angleBetween(a, c) >= rules.cornerMinAngleDeg));
  const exposures = [...exposure]
    .sort(([a], [c]) => a - c)
    .map(([bearing_deg, length_mm]) => ({ bearing_deg, length_mm }));
  return { value, source: "derived", exposures };
}
