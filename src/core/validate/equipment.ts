// FIX-01, FIX-02, EQP-01 to EQP-07, ELE-01 to ELE-05 (SPEC 4.5).
//
// Contract: `equipmentIssues(model)` returns the issues of these codes only. A fixture, or ceiling,
// floor, or space equipment, whose space is missing or has no shape is REF-01 (ids.ts) and gets no
// containment check; wall equipment whose edge is missing is REF-01 and gets no other wall check. `face`
// is decided by `Plane.validTarget` (EQP-01). EQP-02 is `parentheticalWarning` when a height needed to
// decide it is unknown (S80). Circuits and switch targets are looked up in the unit type
// (`UnitTypeModel.ids`), across all its levels and its unit-wide equipment.

import type { DataMap } from "../evaluate/data.ts";
import { type IRegion, locatePoint, regionWithin } from "../geom/exact.ts";
import { footprintRegion, gridPoint } from "../geom/footprint.ts";
import { compareToLength, defaultCeiling, exceedsCeiling } from "./heights.ts";
import { type Issue, issue, parentheticalWarning } from "./issue.ts";
import type { DocModel, LevelModel, UnitTypeModel } from "./model.ts";
import { openingSpan } from "./openings.ts";

type XY = readonly [bigint, bigint];

const POSITIONED = new Set(["wall", "ceiling", "floor"]);
const CONTROLLABLE = new Set(["light", "ventilation_fan", "outlet"]);

// A footprint inside its space, touching allowed (SPEC 8.2). Shared with LAY-01.
export function fitsIn(item: DataMap, region: IRegion): boolean {
  const size = item.size as DataMap;
  const fp = footprintRegion(item.center as unknown as XY, size.width_mm as bigint, size.depth_mm as bigint, item.front_deg as bigint);
  return regionWithin(fp, region);
}

function levelIssues(lv: LevelModel, out: Issue[]): void {
  const plane = lv.plane;
  for (const f of (lv.data.fixtures ?? []) as readonly DataMap[]) {
    const at = `${plane.where} fixture ${f.id as string}`;
    if (f.status === "absent") out.push(issue("FIX-02", `${at}: a fixture with a position cannot be absent`));
    const shape = plane.shape(f.space as string);
    if (shape !== undefined && !fitsIn(f, shape.region)) {
      out.push(issue("FIX-01", `${at}: the footprint leaves space ${f.space as string}`));
    }
  }
  for (const q of (lv.data.equipment ?? []) as readonly DataMap[]) {
    const at = `${plane.where} equipment ${q.id as string}`;
    const m = q.mount as DataMap;
    if (m.kind === "unit") out.push(issue("EQP-06", `${at}: unit-wide equipment belongs in unit_type.equipment`));
    if (POSITIONED.has(m.kind as string)) {
      if (q.quantity !== undefined) out.push(issue("EQP-04", `${at}: equipment with a position takes no quantity`));
      if (q.status === "absent") out.push(issue("EQP-05", `${at}: equipment with a position cannot be absent`));
    }
    if (m.kind === "wall") wallIssues(lv, q, at, out);
    if (m.kind === "ceiling" || m.kind === "floor") {
      const shape = plane.shape(m.space as string);
      if (shape !== undefined && locatePoint(gridPoint(m.at as unknown as XY), shape.region) === "outside") {
        out.push(issue("EQP-03", `${at}: the position is outside space ${m.space as string}`));
      }
    }
  }
}

function wallIssues(lv: LevelModel, q: DataMap, at: string, out: Issue[]): void {
  const plane = lv.plane;
  const m = q.mount as DataMap;
  const edgeId = m.edge as string;
  const edge = plane.edges.get(edgeId);
  if (edge === undefined) return;
  const face = m.face as string;
  const offset = m.offset_mm as bigint;
  const height = m.height_mm as bigint | undefined;
  const past = compareToLength(plane, edgeId, 2n * offset);
  if (edge.kind !== "wall") out.push(issue("EQP-01", `${at}: edge ${edgeId} is not a wall`));
  if (!plane.validTarget(edgeId, face)) {
    out.push(issue("EQP-01", `${at}: "${face}" is not a space next to edge ${edgeId} (or exterior)`));
  }
  if (past === 1) out.push(issue("EQP-01", `${at}: offset_mm exceeds the length of edge ${edgeId}`));
  if (height !== undefined && plane.spaces.has(face)) {
    if (exceedsCeiling(plane, defaultCeiling(lv), face, edgeId, 2n * offset, height) === true) {
      out.push(issue("EQP-07", `${at}: the height (${height} mm) is above the ceiling of ${face}`));
    }
  }
  // Twice the positions, so that half the equipment's width stays an integer.
  const width = ((q.spec as DataMap | undefined)?.width_mm as bigint | undefined) ?? 0n;
  for (const o of plane.openingsByEdge.get(edgeId) ?? []) {
    const lo = 2n * (o.offset_mm as bigint);
    const hi = lo + 2n * (o.width_mm as bigint);
    if (!(lo < 2n * offset + width && 2n * offset - width < hi)) continue;
    const { bottom, top } = openingSpan(plane, o);
    if (height === undefined || bottom === undefined || top === undefined) {
      out.push(parentheticalWarning("EQP-02", `${at}: overlaps opening ${o.id as string} along the edge, and a height is unknown`));
    } else if (bottom <= height && height <= top) {
      out.push(issue("EQP-02", `${at}: lies inside opening ${o.id as string}`));
    }
  }
}

function electricalIssues(t: UnitTypeModel, out: Issue[]): void {
  const at = `unit type ${t.id}`;
  const equipment = t.ids.entries.filter((e) => e.kind === "equipment").map((e) => e.data);
  for (const q of equipment) {
    if (q.type !== "distribution_board") continue;
    const seen = new Set<bigint>();
    for (const c of ((q.spec as DataMap | undefined)?.circuits ?? []) as readonly DataMap[]) {
      const n = c.number as bigint;
      if (seen.has(n)) out.push(issue("ELE-01", `${at} distribution board ${q.id as string}: circuit number ${n} is used twice`));
      seen.add(n);
    }
  }
  for (const q of equipment) {
    const ref = q.circuit as string | undefined;
    if (ref === undefined) continue;
    const c = t.ids.byId.get(ref);
    if (c === undefined || c.kind !== "circuit") {
      out.push(issue("ELE-01", `${at} equipment ${q.id as string}: "${ref}" is not a circuit of this unit type`));
      continue;
    }
    const v = (q.spec as DataMap | undefined)?.voltage as bigint | undefined;
    if (v !== undefined && v !== c.data.voltage) {
      out.push(issue("ELE-02", `${at} equipment ${q.id as string}: ${v} V equipment on a ${c.data.voltage as bigint} V circuit`));
    }
  }
  // Switches without a group form a set of their own; keys keep the two kinds apart.
  const sets = new Map<string, DataMap[]>();
  const controllers = new Map<string, Set<string>>();
  for (const q of equipment) {
    if (q.type !== "switch") continue;
    const sw = `${at} switch ${q.id as string}`;
    const ways = ((q.spec as DataMap | undefined)?.ways as bigint | undefined) ?? 1n;
    const controls = (q.controls ?? []) as readonly string[];
    for (const target of controls) {
      const e = t.ids.byId.get(target);
      if (e === undefined || e.kind !== "equipment" || !CONTROLLABLE.has(e.data.type as string)) {
        out.push(issue("ELE-03", `${sw}: "${target}" is not a light, ventilation fan, or outlet of this unit type`));
      }
    }
    const group = q.group as string | undefined;
    if (ways === 1n && group !== undefined) out.push(issue("ELE-04", `${sw}: a one-way switch takes no group`));
    if (ways !== 1n && group === undefined) out.push(issue("ELE-04", `${sw}: a three- or four-way switch needs a group`));
    const key = group === undefined ? `switch ${q.id as string}` : `group ${group}`;
    sets.set(key, [...(sets.get(key) ?? []), q]);
    for (const target of controls) controllers.set(target, (controllers.get(target) ?? new Set()).add(key));
  }
  for (const [key, members] of sets) {
    if (key.startsWith("switch ")) continue;
    const threes = members.filter((q) => (q.spec as DataMap | undefined)?.ways === 3n).length;
    if (threes !== 2) out.push(issue("ELE-04", `${at} ${key}: needs exactly two three-way switches (has ${threes})`));
    const targets = new Set(members.map((q) => [...((q.controls ?? []) as readonly string[])].sort().join("\u0000")));
    if (targets.size > 1) out.push(issue("ELE-04", `${at} ${key}: the switches control different equipment`));
  }
  for (const [target, keys] of controllers) {
    if (keys.size > 1) out.push(issue("ELE-05", `${at} equipment ${target}: controlled from ${[...keys].join(", ")}`));
  }
}

export function equipmentIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  for (const b of m.buildings) {
    for (const t of b.unitTypes) {
      for (const q of (t.data.equipment ?? []) as readonly DataMap[]) {
        if ((q.mount as DataMap).kind !== "unit") {
          out.push(issue("EQP-06", `unit type ${t.id} equipment ${q.id as string}: unit_type.equipment takes only mount unit`));
        }
      }
      for (const lv of t.levels) levelIssues(lv, out);
      electricalIssues(t, out);
    }
  }
  return out;
}
