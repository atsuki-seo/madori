// ID-01, REF-01, REF-02, REF-03 (SPEC 3.2).
//
// References checked here: the nodes of edges, space rings, and roof planes (REF-03); `edge` of openings
// and wall equipment, `space` of fixtures and of ceiling, floor, and space equipment, within their own
// plane; a unit's `type`, `placement.floor`, and `listing.target`. The other reference fields have a
// rule of their own that already says the target exists and fits, and they report through it as the
// reference implementation does: `face` (EQP-01), `into` (OPN-04), `circuit` (ELE-01), `controls`
// (ELE-03), `spec.to_level` (STR-01), `spec.stairs` (STR-03), and a layout item's `level` and `space`
// (LAY-01).

import type { DataMap } from "../evaluate/data.ts";
import { type Issue, issue } from "./issue.ts";
import type { DocModel, ElementKind, IdScope, Plane } from "./model.ts";

export function idIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  const scopes = [
    m.ids,
    ...m.buildings.flatMap((b) => [...(b.floors ?? []).map((f) => f.ids), ...b.unitTypes.map((t) => t.ids)]),
  ];
  for (const scope of scopes) uniqueIds(scope, out);
  for (const b of m.buildings) {
    for (const f of b.floors ?? []) planeRefs(f.plane, f.ids, out);
    for (const t of b.unitTypes) for (const lv of t.levels) planeRefs(lv.plane, t.ids, out);
    for (const pl of b.roof?.planes ?? []) {
      if (pl.missingNodes.length > 0) {
        out.push(issue("REF-03", `${b.id} roof plane ${pl.id}: nodes ${list(pl.missingNodes)} do not exist`));
      }
    }
    const floorIds = new Set((b.floors ?? []).map((f) => f.id));
    for (const u of b.units) {
      const where = `unit ${u.id as string}`;
      need(m.ids, u.type as string, "unit_type", `${where}.type`, out);
      const pl = u.placement as DataMap | undefined;
      if (b.floors !== undefined && pl !== undefined && !floorIds.has(pl.floor as string)) {
        notFound(m.ids, pl.floor as string, "building_floor", `${where}.placement.floor`, `building ${b.id}`, out);
      }
    }
  }
  const target = (m.doc.listing as DataMap | undefined)?.target as DataMap | undefined;
  if (target !== undefined) need(m.ids, target.ref as string, target.kind as ElementKind, "listing.target", out);
  return out;
}

function uniqueIds(scope: IdScope, out: Issue[]): void {
  const seen = new Map<string, ElementKind>();
  for (const { id, kind } of scope.entries) {
    if (id === "exterior") {
      out.push(issue("ID-01", `${scope.name}: "exterior" means outside the unit and cannot be an id (${kind})`));
    }
    const first = seen.get(id);
    if (first === undefined) seen.set(id, kind);
    else out.push(issue("ID-01", `${scope.name}: id "${id}" is used twice (${first} and ${kind})`));
  }
}

function planeRefs(plane: Plane, scope: IdScope, out: Issue[]): void {
  const at = plane.where;
  for (const e of plane.edges.values()) {
    for (const end of [e.from, e.to]) {
      if (!plane.nodes.has(end)) out.push(issue("REF-03", `${at} edge ${e.id}: node "${end}" does not exist`));
    }
  }
  for (const s of plane.spaces.values()) {
    if (s.status.kind === "unclosed" && s.status.missingNodes.length > 0) {
      out.push(issue("REF-03", `${at} space ${s.id}: nodes ${list(s.status.missingNodes)} do not exist`));
    }
  }
  const edge = (ref: string, where: string) => {
    if (!plane.edges.has(ref)) notFound(scope, ref, "edge", where, at, out);
  };
  // Containment in the space is checked next (FIX-01, EQP-03), so a space whose outline does not close
  // cannot be used; the reference implementation reports it as REF-01 too, and SPEC 8 does not say
  // otherwise.
  const space = (ref: string, where: string) => {
    if (!plane.spaces.has(ref)) notFound(scope, ref, "space", where, at, out);
    else if (plane.shape(ref) === undefined) {
      out.push(issue("REF-01", `${where}: space "${ref}" has no closed outline on ${at}`));
    }
  };
  for (const o of elements(plane.data, "openings")) edge(o.edge as string, `${at} opening ${o.id as string}`);
  for (const f of elements(plane.data, "fixtures")) space(f.space as string, `${at} fixture ${f.id as string}`);
  for (const q of elements(plane.data, "equipment")) {
    const mount = q.mount as DataMap;
    const where = `${at} equipment ${q.id as string}`;
    if (mount.kind === "wall") edge(mount.edge as string, where);
    else if (mount.kind !== "unit") space(mount.space as string, where);
  }
}

function need(scope: IdScope, ref: string, kind: ElementKind, where: string, out: Issue[]): void {
  const found = scope.byId.get(ref);
  if (found === undefined) out.push(issue("REF-01", `${where}: "${ref}" does not exist`));
  else if (found.kind !== kind) out.push(issue("REF-02", `${where}: "${ref}" is a ${found.kind}, not a ${kind}`));
}

// A reference that did not resolve where it must (`within`): REF-02 when the id names an element of
// another kind in the scope, otherwise REF-01.
function notFound(scope: IdScope, ref: string, kind: ElementKind, where: string, within: string, out: Issue[]) {
  const other = scope.byId.get(ref);
  if (other !== undefined && other.kind !== kind) {
    out.push(issue("REF-02", `${where}: "${ref}" is a ${other.kind}, not a ${kind}`));
  } else {
    out.push(issue("REF-01", `${where}: ${kind} "${ref}" does not exist on ${within}`));
  }
}

function elements(d: DataMap, key: string): readonly DataMap[] {
  return (Object.hasOwn(d, key) ? d[key] : []) as readonly DataMap[];
}

const list = (ids: readonly string[]) => ids.map((n) => `"${n}"`).join(", ");
