// OPN-01 to OPN-06 (SPEC 4.4, 4.5), on unit levels and building floors.
//
// Contract: `openingIssues(model)` returns the issues of these codes only. An opening whose edge does
// not exist is REF-01 (ids.ts) and gets no other check. `Plane.openingsByEdge` holds the openings of
// each existing edge by offset; `Plane.length` is undefined for an edge with a missing node, and checks
// that need it are skipped. `into` targets are decided by `Plane.validTarget`.

import type { DataMap } from "../evaluate/data.ts";
import { compareToLength, defaultCeiling, exceedsCeiling } from "./heights.ts";
import { type Issue, issue } from "./issue.ts";
import type { DocModel, Plane } from "./model.ts";

export interface OpeningSpan {
  readonly bottom: bigint | undefined;
  readonly top: bigint | undefined;
}

// SPEC 4.4: a window spans sill_mm to sill_mm + height_mm; any other opening starts at the lower floor
// of the spaces on its two sides. Unknown parts are undefined.
export function openingSpan(plane: Plane, o: DataMap): OpeningSpan {
  let bottom: bigint | undefined;
  if (o.kind === "window") {
    bottom = (o.window as DataMap | undefined)?.sill_mm as bigint | undefined;
  } else {
    for (const sid of plane.neighbors(o.edge as string)) {
      const f = (plane.spaces.get(sid)!.data.floor_offset_mm as bigint | undefined) ?? 0n;
      if (bottom === undefined || f < bottom) bottom = f;
    }
  }
  const height = o.height_mm as bigint | undefined;
  return { bottom, top: bottom === undefined || height === undefined ? undefined : bottom + height };
}

function planeOpenings(plane: Plane, levelDefault: bigint | undefined, out: Issue[]): void {
  for (const o of (plane.data.openings ?? []) as readonly DataMap[]) {
    const edgeId = o.edge as string;
    const edge = plane.edges.get(edgeId);
    if (edge === undefined) continue;
    const at = `${plane.where} opening ${o.id as string}`;
    const offset = o.offset_mm as bigint;
    const width = o.width_mm as bigint;
    if (edge.kind !== "wall") out.push(issue("OPN-01", `${at}: openings go only on walls (edge ${edgeId} is ${edge.kind})`));
    if (compareToLength(plane, edgeId, 2n * (offset + width)) === 1) {
      out.push(issue("OPN-02", `${at}: offset_mm + width_mm exceeds the length of edge ${edgeId}`));
    }
    for (const key of ["door", "folding_door"]) {
      const into = (o[key] as DataMap | undefined)?.into as string | undefined;
      if (into !== undefined && !plane.validTarget(edgeId, into)) {
        out.push(issue("OPN-04", `${at}: "${into}" is not a space next to edge ${edgeId} (or exterior)`));
      }
    }
    const door = o.door as DataMap | undefined;
    if (door !== undefined) {
      const hinged = door.leaf === "single" || door.leaf === "unequal";
      if (hinged && door.hinge === undefined) out.push(issue("OPN-05", `${at}: a single or unequal door needs a hinge`));
      if (door.leaf === "double" && door.hinge !== undefined) out.push(issue("OPN-05", `${at}: a double door takes no hinge`));
    }
    const { top } = openingSpan(plane, o);
    if (top === undefined) continue;
    for (const sid of plane.neighbors(edgeId)) {
      if (exceedsCeiling(plane, levelDefault, sid, edgeId, 2n * offset + width, top) === true) {
        out.push(issue("OPN-06", `${at}: the top (${top} mm) is above the ceiling of ${sid}`));
      }
    }
  }
  for (const [edgeId, on] of plane.openingsByEdge) {
    on.forEach((a, i) => {
      for (const b of on.slice(i + 1)) {
        if ((a.offset_mm as bigint) + (a.width_mm as bigint) > (b.offset_mm as bigint)) {
          out.push(issue("OPN-03", `${plane.where} edge ${edgeId}: openings ${a.id as string} and ${b.id as string} overlap`));
        }
      }
    });
  }
}

export function openingIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  for (const b of m.buildings) {
    for (const f of b.floors ?? []) planeOpenings(f.plane, undefined, out);
    for (const t of b.unitTypes) for (const lv of t.levels) planeOpenings(lv.plane, defaultCeiling(lv), out);
  }
  return out;
}
