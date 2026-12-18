import type { Point } from "../geom/arc.ts";
import { bearingDeg, transformVector } from "../geom/transform.ts";
import { tsuboHundredths } from "../num/area.ts";
import {
  type BuildingModel,
  type LevelModel,
  levelsByOrder,
  placementOf,
  storeyNumber,
  storeys,
  type UnitTypeModel,
  unitTypeOf,
} from "../validate/model.ts";
import { type BeyondOutput, type CornerOutput, corner, exterior, type Surroundings } from "./exterior.ts";
import { daylight, type FacingOutput, facing, facingWindow, windows } from "./facing.ts";
import { type Feature, features, fixturesOf } from "./features.ts";
import { type BuildIssue, field, list, toDouble } from "./issues.ts";
import { idsOfKinds, type LayoutOutput, layout } from "./layout.ts";
import type { BuildRuleset } from "./ruleset.ts";
import { levelSpaces, type SpaceOutput } from "./spaces.ts";

export interface LevelArea {
  readonly level: string;
  readonly kind: "storey" | "mezzanine";
  readonly floor_number: number | null;
  readonly elevation_mm: number | null;
  readonly area_mm2: number;
}

export interface AreaOutput {
  readonly basis: "wall_center";
  readonly floor_area_mm2: number;
  readonly floor_area_m2: number;
  readonly inner_floor_area_mm2: number | null;
  readonly tsubo: number;
  readonly outdoor_mm2: number;
  readonly excluded_mm2: number;
  readonly by_level: readonly LevelArea[];
}

export interface FloorsOutput {
  readonly storeys: readonly { readonly level: string; readonly number: number | null }[];
  readonly top_floor: boolean | null;
}

export interface Connection {
  readonly via: string;
  readonly kind: string;
  readonly between: readonly [string, string];
}

export interface UnitOutput {
  readonly unit: string;
  readonly room_number: string | null;
  readonly type: string;
  readonly mirror: boolean;
  readonly layout: LayoutOutput;
  readonly area: AreaOutput;
  readonly floors: FloorsOutput;
  readonly facing: FacingOutput | null;
  readonly corner: CornerOutput;
  readonly beyond: readonly BeyondOutput[];
  readonly spaces: readonly SpaceOutput[];
  readonly connections: readonly Connection[];
  readonly features: readonly Feature[];
  readonly left_behind: readonly string[];
}

const num = (v: bigint | undefined) => (v === undefined ? null : Number(v));

function connections(lv: LevelModel): Connection[] {
  const plane = lv.plane;
  const between = (edge: string): [string, string] => {
    const { left, right } = plane.sides(edge);
    return [left ?? "exterior", right ?? "exterior"];
  };
  return [
    ...list(lv.data, "openings")
      .filter((o) => o.kind !== "window")
      .map((o) => ({ via: o.id as string, kind: o.kind as string, between: between(o.edge as string) })),
    ...[...plane.edges.values()]
      .filter((e) => e.kind === "virtual")
      .map((e) => ({ via: e.id, kind: "virtual", between: between(e.id) })),
  ];
}

function elevations(
  t: UnitTypeModel,
  storeyNumbers: ReadonlyMap<string, bigint | undefined>,
  floorElevation: ((n: bigint) => bigint) | undefined,
): Map<string, bigint | undefined> {
  const out = new Map<string, bigint | undefined>();
  const st = storeys(t);
  for (const lv of levelsByOrder(t)) {
    if (lv.kind === "storey") {
      if (floorElevation !== undefined) {
        out.set(lv.id, floorElevation(storeyNumbers.get(lv.id)!) - floorElevation(storeyNumbers.get(st[0]!.id)!));
      } else {
        out.set(lv.id, lv === st[0] ? 0n : (field(lv.data, "elevation_mm") as bigint | undefined));
      }
    } else {
      const below = st.filter((s) => s.order < lv.order).at(-1)!;
      const base = out.get(below.id);
      out.set(lv.id, base === undefined ? undefined : base + (lv.data.elevation_mm as bigint));
    }
  }
  return out;
}

export function deriveUnit(
  b: BuildingModel,
  unitIndex: number,
  around: Surroundings | undefined,
  rules: BuildRuleset,
  issues: BuildIssue[],
): UnitOutput {
  const u = b.units[unitIndex]!;
  const id = u.id as string;
  const t = unitTypeOf(b, u)!;
  const mirror = u.mirror === true;
  const pl = placementOf(u);
  const floors = b.floors ?? [];
  const north = toDouble(field(pl !== undefined ? b.data : u, "north_deg"));
  const trueBearing = (v: Point) => bearingDeg(transformVector(v, mirror, pl?.rotation ?? 0), north ?? Number.NaN);

  const base = pl !== undefined ? floors.find((f) => f.id === pl.floor)!.number : (field(u, "floor") as bigint | undefined);
  const st = storeys(t);
  const storeyNumbers = new Map(st.map((lv, i) => [lv.id, base === undefined ? undefined : storeyNumber(base, i)]));
  const elevation = elevations(
    t,
    storeyNumbers,
    pl === undefined ? undefined : (n) => floors.find((f) => f.number === n)!.data.elevation_mm as bigint,
  );

  const spaces: SpaceOutput[] = [];
  const byLevel: LevelArea[] = [];
  let total = 0;
  let inner: number | undefined = 0;
  let outdoor = 0;
  let excluded = 0;
  for (const lv of t.levels) {
    const r = levelSpaces(id, lv, rules, issues);
    spaces.push(...r.spaces);
    total += r.countedMm2;
    inner = inner === undefined || r.innerMm2 === undefined ? undefined : inner + r.innerMm2;
    outdoor += r.outdoorMm2;
    excluded += r.excludedMm2;
    byLevel.push({
      level: lv.id,
      kind: lv.kind,
      floor_number: num(storeyNumbers.get(lv.id)),
      elevation_mm: num(elevation.get(lv.id)),
      area_mm2: r.countedMm2,
    });
  }
  const bySpace = new Map(spaces.map((s) => [s.space, s]));

  const lay = layout(id, spaces, rules, issues);
  const habitable = idsOfKinds(spaces, rules.habitableKinds);
  const wins = windows(t.levels);
  daylight(id, habitable, wins, bySpace, rules, issues);
  const w = facingWindow(wins, idsOfKinds(spaces, rules.kitchenKinds), habitable, bySpace);

  const { beyond, exposure } = exterior({
    unitIndex,
    placement: pl,
    surroundings: around,
    storeys: st.map((level) => ({ level, number: storeyNumbers.get(level.id) })),
    trueBearing,
  });
  const cornerOut: CornerOutput =
    pl !== undefined ? corner(exposure, rules) : { value: (field(u, "corner") as boolean | undefined) ?? null, source: "input" };

  const numbers = st.map((lv) => storeyNumbers.get(lv.id));
  const kind = b.data.kind;
  const topFloor =
    (kind === "mansion" || kind === "apartment") && numbers.length > 0 && numbers.every((n) => n !== undefined)
      ? numbers.reduce((a, c) => (c! > a! ? c : a)) === (b.data.floors_above as bigint)
      : null;

  const planeSpaces = new Map(t.levels.flatMap((lv) => [...lv.plane.spaces.values()].map((s) => [s.id, s] as const)));
  const feats = features({
    spaceKinds: planeSpaces,
    fixtures: fixturesOf(t.levels),
    equipment: [...t.levels.flatMap((lv) => list(lv.data, "equipment")), ...list(t.data, "equipment")],
    corner: cornerOut.value,
    topFloor,
    amenities: (field(b.data, "amenities") ?? []) as readonly string[],
  });

  return {
    unit: id,
    room_number: (field(u, "room_number") as string | undefined) ?? null,
    type: t.id,
    mirror,
    layout: lay,
    area: {
      basis: "wall_center",
      floor_area_mm2: total,
      floor_area_m2: total / 1e6,
      inner_floor_area_mm2: inner ?? null,
      tsubo: Number(tsuboHundredths(BigInt(total), rules.tsuboPerM2x10000)) / 100,
      outdoor_mm2: outdoor,
      excluded_mm2: excluded,
      by_level: byLevel,
    },
    floors: { storeys: st.map((lv) => ({ level: lv.id, number: num(storeyNumbers.get(lv.id)) })), top_floor: topFloor },
    facing: w === undefined || north === undefined ? null : facing(w, trueBearing),
    corner: cornerOut,
    beyond,
    spaces,
    connections: t.levels.flatMap(connections),
    features: feats.features,
    left_behind: feats.leftBehind,
  };
}
