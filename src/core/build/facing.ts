import type { DataMap } from "../evaluate/data.ts";
import type { Point } from "../geom/arc.ts";
import { roundHalfUp } from "../geom/float.ts";
import { type Dir8, dir8 } from "../geom/transform.ts";
import type { LevelModel } from "../validate/model.ts";
import { type BuildIssue, drv, field, list } from "./issues.ts";
import type { BuildRuleset } from "./ruleset.ts";
import type { SpaceOutput } from "./spaces.ts";

export interface FacingOutput {
  readonly bearing_deg: number;
  readonly dir8: Dir8;
  readonly opening: string;
}

interface Window {
  readonly id: string;
  readonly space: string;
  readonly widthMm: bigint;
  readonly heightMm: bigint | undefined;
  readonly normal: Point;
}

export function windows(levels: readonly LevelModel[]): Window[] {
  const out: Window[] = [];
  for (const lv of levels) {
    const plane = lv.plane;
    for (const o of list(lv.data, "openings")) {
      if (o.kind !== "window") continue;
      const edge = o.edge as string;
      const width = o.width_mm as bigint;
      // Every space next to the window gets an entry; only kitchen and habitable spaces are ever looked
      // up, so a window facing only outdoor or common areas never counts (SPEC 9.5, S95).
      for (const sid of plane.neighbors(edge)) {
        const at = Number(o.offset_mm as bigint) + Number(width) / 2;
        const [, normal] = plane.outward(edge, sid, at)!;
        out.push({ id: o.id as string, space: sid, widthMm: width, heightMm: field(o, "height_mm") as bigint | undefined, normal });
      }
    }
  }
  return out;
}

export function daylight(
  unitId: string,
  habitable: readonly string[],
  wins: readonly Window[],
  spaces: ReadonlyMap<string, SpaceOutput>,
  rules: BuildRuleset,
  issues: BuildIssue[],
): void {
  const [num, den] = rules.daylightRatio;
  for (const sid of habitable) {
    const ws = wins.filter((w) => w.space === sid);
    if (ws.some((w) => w.heightMm === undefined)) {
      issues.push(drv("DRV-04", [unitId, sid], `${sid}: a window's height is unknown, so daylight cannot be judged`));
    } else if (ws.reduce((a, w) => a + w.widthMm * w.heightMm!, 0n) * den < BigInt(spaces.get(sid)!.area_mm2) * num) {
      issues.push(drv("DRV-05", [unitId, sid], `${sid}: the window area is below ${num}/${den} of the floor area`));
    }
  }
}

const byIdOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function facingWindow(
  wins: readonly Window[],
  kitchen: readonly string[],
  habitable: readonly string[],
  spaces: ReadonlyMap<string, SpaceOutput>,
): Window | undefined {
  let cands = wins.filter((w) => kitchen.includes(w.space));
  if (cands.length === 0 && habitable.length > 0) {
    const largest = [...habitable].sort(
      (a, b) => spaces.get(b)!.area_mm2 - spaces.get(a)!.area_mm2 || byIdOrder(a, b),
    )[0];
    cands = wins.filter((w) => w.space === largest);
  }
  return [...cands].sort((a, b) => (a.widthMm > b.widthMm ? -1 : a.widthMm < b.widthMm ? 1 : byIdOrder(a.id, b.id)))[0];
}

export function facing(w: Window, trueBearing: (v: Point) => number): FacingOutput {
  const br = trueBearing(w.normal);
  return { bearing_deg: roundHalfUp(br * 10) / 10, dir8: dir8(br), opening: w.id };
}
