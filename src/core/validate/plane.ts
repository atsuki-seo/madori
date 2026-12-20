// GEO-01 to GEO-08, ARC-01, EDG-01 to EDG-06 (SPEC 4.2), on every plane: unit levels and building floors.
//
// Contract: `planeIssues(model)` returns the issues of these codes only. The topology facts come from
// the model (model.ts): `Plane.zeroLength` (GEO-01), `duplicatePairs` (GEO-02), space status `unclosed`
// with `gaps` (GEO-05; `missingNodes` is REF-03 and belongs to ids.ts), `invalid` (GEO-05),
// `sideConflicts` (GEO-06), and `sides`/`neighbors`/`holeEdges` for the edge kind rules. EDG-02 for a
// one-sided wall without `beyond` in a unit level of a building without floors is
// `parentheticalWarning` (S79); building floors take no `beyond` (BLD-04, building.ts) and their
// one-sided virtual edges are BLD-08, not EDG-01. Exact predicates only (SPEC 8.2, D8).

import { field } from "../data/access.ts";
import type { DataMap } from "../data/index.ts";
import { gridEdgePoints, toGrid } from "../geom/arc.ts";
import { type IPoint, orientation, overlaps } from "../geom/exact.ts";
import { issue, type Issue, parentheticalWarning } from "./issue.ts";
import type { DocModel, Plane, SpaceGroup, SpaceShape } from "./model.ts";

export function planeIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  for (const b of m.buildings) {
    for (const f of b.floors ?? []) checkPlane(f.plane, true, out);
    for (const t of b.unitTypes) {
      for (const lv of t.levels) {
        checkPlane(lv.plane, false, out);
        // The reference implementation asks for `beyond` only on storeys: a mezzanine's walls stand inside
        // the unit, over the storey below (SPEC 4.2 and 8.3 are silent).
        if (b.floors === undefined && lv.kind === "storey") unknownBeyond(lv.plane, out);
      }
    }
  }
  return out;
}

function checkPlane(p: Plane, buildingFloor: boolean, out: Issue[]): void {
  const at = p.where;
  for (const e of p.zeroLength) out.push(issue("GEO-01", `${at} edge ${e}: has zero length`));
  for (const [a, b] of p.duplicatePairs) {
    out.push(issue("GEO-02", `${at} edges ${a} and ${b}: join the same pair of nodes`));
  }

  const lines = new Map<string, Polyline>();
  const zero = new Set(p.zeroLength);
  for (const e of p.edges.values()) {
    if (e.ends === undefined || zero.has(e.id)) continue;
    const [[x0, y0], [x1, y1]] = e.ends;
    const dx = BigInt(x1 - x0);
    const dy = BigInt(y1 - y0);
    const s = BigInt(e.sagitta);
    if (4n * s * s > dx * dx + dy * dy) {
      out.push(issue("ARC-01", `${at} edge ${e.id}: the sagitta exceeds half the chord (split arcs over a semicircle)`));
    }
    lines.set(e.id, polyline(gridEdgePoints(e.ends[0], e.ends[1], e.sagitta)));
  }

  for (const [id, line] of lines) {
    const e = p.edges.get(id)!;
    for (const [n, xy] of p.nodes) {
      if (n === e.from || n === e.to) continue;
      const g = toGrid(xy);
      if (inBox(g, line.box) && line.segments.some(([a, b]) => onSegment(g, a, b))) {
        out.push(issue("GEO-03", `${at} edge ${id}: node "${n}" lies on it (split the edge there)`));
      }
    }
  }
  const ids = [...lines.keys()];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      if (crossOutsideNodes(lines.get(ids[i]!)!, lines.get(ids[j]!)!)) {
        out.push(issue("GEO-04", `${at} edges ${ids[i]} and ${ids[j]}: cross or overlap away from a node`));
      }
    }
  }

  const shaped: [string, SpaceShape][] = [];
  for (const s of p.spaces.values()) {
    if (s.status.kind === "unclosed") {
      for (const [a, b] of s.status.gaps) {
        out.push(issue("GEO-05", `${at} space ${s.id}: no edge joins nodes ${a} and ${b}`));
      }
    } else if (s.status.kind === "invalid") {
      out.push(issue("GEO-05", `${at} space ${s.id}: the outline intersects itself`));
    } else {
      shaped.push([s.id, s.status.shape]);
    }
  }
  for (const c of p.sideConflicts) {
    out.push(issue("GEO-06", `${at} edge ${c.edge}: spaces ${c.first} and ${c.second} are both on its ${c.side}`));
  }
  for (let i = 0; i < shaped.length; i++) {
    for (let j = i + 1; j < shaped.length; j++) {
      const [a, sa] = shaped[i]!;
      const [b, sb] = shaped[j]!;
      if (overlaps(sa.region, sb.region)) out.push(issue("GEO-07", `${at} spaces ${a} and ${b} overlap`));
    }
  }

  for (const e of p.edges.values()) {
    const filled = p.neighbors(e.id).map((s) => p.spaces.get(s)!.group);
    const where = `${at} edge ${e.id}`;
    if (filled.length === 0) {
      out.push(issue("GEO-08", `${where}: is not on the boundary of any space`));
      continue;
    }
    if (e.kind === "virtual" && filled.length === 2 && isOutside(filled[0]!) !== isOutside(filled[1]!)) {
      out.push(issue("EDG-05", `${where}: a virtual boundary cannot separate indoors from outdoor or common space`));
    }
    if (p.holeEdges.has(e.id) && e.kind !== "wall") {
      out.push(issue("EDG-06", `${where}: the outline of a hole must be a wall`));
    }
    if (e.kind === "virtual" && filled.length < 2 && !buildingFloor) {
      out.push(issue("EDG-01", `${where}: a virtual boundary needs a space on both sides`));
    }
    if (e.kind === "wall" && filled.every((g) => g === "outdoor")) {
      out.push(issue("EDG-03", `${where}: the wall touches no indoor or common space`));
    }
    if (e.kind === "wall" && filled.length === 2 && hasBeyond(e.data)) {
      out.push(issue("EDG-02", `${where}: a wall with spaces on both sides cannot have wall.beyond`));
    }
    if (e.kind === "railing" && filled.some((g) => !isOutside(g))) {
      out.push(issue("EDG-04", `${where}: an edge touching an indoor space cannot be a railing`));
    }
  }
}

// S79: what lies beyond a one-sided wall is unknown. A hole's outline has nothing beyond it.
function unknownBeyond(p: Plane, out: Issue[]): void {
  for (const e of p.edges.values()) {
    if (e.kind !== "wall" || p.holeEdges.has(e.id) || hasBeyond(e.data)) continue;
    if (p.neighbors(e.id).length === 1) {
      out.push(parentheticalWarning("EDG-02", `${p.where} edge ${e.id}: what lies beyond the one-sided wall (wall.beyond) is unknown`));
    }
  }
}

const isOutside = (g: SpaceGroup) => g === "outdoor" || g === "common";

function hasBeyond(edge: DataMap): boolean {
  const wall = field(edge, "wall") as DataMap | undefined;
  return wall !== undefined && Object.hasOwn(wall, "beyond");
}

interface Box {
  readonly lo: IPoint;
  readonly hi: IPoint;
}

interface Polyline {
  readonly ends: readonly [IPoint, IPoint];
  readonly segments: readonly (readonly [IPoint, IPoint])[];
  readonly box: Box;
}

function polyline(grid: readonly IPoint[]): Polyline {
  // Rounding to the grid can merge neighboring points of a very short arc.
  const points = grid.filter((q, i) => i === 0 || !same(q, grid[i - 1]!));
  const segments = points.slice(1).map((b, i) => [points[i]!, b] as const);
  return { ends: [points[0]!, points.at(-1)!], segments, box: boxOf(points) };
}

function boxOf(points: readonly IPoint[]): Box {
  let [lx, ly] = points[0]!;
  let [hx, hy] = points[0]!;
  for (const [x, y] of points) {
    if (x < lx) lx = x;
    if (x > hx) hx = x;
    if (y < ly) ly = y;
    if (y > hy) hy = y;
  }
  return { lo: [lx, ly], hi: [hx, hy] };
}

const inBox = ([x, y]: IPoint, b: Box) => b.lo[0] <= x && x <= b.hi[0] && b.lo[1] <= y && y <= b.hi[1];

const boxesMeet = (a: Box, b: Box) =>
  a.lo[0] <= b.hi[0] && b.lo[0] <= a.hi[0] && a.lo[1] <= b.hi[1] && b.lo[1] <= a.hi[1];

function onSegment(p: IPoint, a: IPoint, b: IPoint): boolean {
  return orientation(a, b, p) === 0 && inBox(p, boxOf([a, b]));
}

const same = (a: IPoint, b: IPoint) => a[0] === b[0] && a[1] === b[1];

// GEO-04: two edges meet anywhere but at an end point they share (by position), or run along each other.
function crossOutsideNodes(a: Polyline, b: Polyline): boolean {
  if (!boxesMeet(a.box, b.box)) return false;
  const shared = a.ends.filter((p) => b.ends.some((q) => same(p, q)));
  for (const [p, r] of a.segments) {
    for (const [c, e] of b.segments) {
      const meet = meeting(p, r, c, e);
      if (meet === "none") continue;
      if (meet === "overlap") return true;
      if (!shared.some((s) => meet.x === s[0] * meet.w && meet.y === s[1] * meet.w)) return true;
    }
  }
  return false;
}

// Where two closed segments meet: nowhere, along a stretch of positive length, or at one point
// (x / w, y / w).
function meeting(p: IPoint, r: IPoint, c: IPoint, e: IPoint): "none" | "overlap" | { x: bigint; y: bigint; w: bigint } {
  if (!boxesMeet(boxOf([p, r]), boxOf([c, e]))) return "none";
  const dx = r[0] - p[0];
  const dy = r[1] - p[1];
  const ex = e[0] - c[0];
  const ey = e[1] - c[1];
  const cx = c[0] - p[0];
  const cy = c[1] - p[1];
  let den = dx * ey - dy * ex;
  if (den === 0n) {
    if (dx * cy - dy * cx !== 0n) return "none";
    // Collinear: project on an axis the line is not perpendicular to.
    const k = dx !== 0n || ex !== 0n ? 0 : 1;
    const from = max(min(p[k], r[k]), min(c[k], e[k]));
    const to = min(max(p[k], r[k]), max(c[k], e[k]));
    if (from > to) return "none";
    if (from < to) return "overlap";
    const at = [p, r, c, e].find((q) => q[k] === from)!;
    return { x: at[0], y: at[1], w: 1n };
  }
  let tn = cx * ey - cy * ex;
  let un = cx * dy - cy * dx;
  if (den < 0n) [den, tn, un] = [-den, -tn, -un];
  if (tn < 0n || tn > den || un < 0n || un > den) return "none";
  return { x: p[0] * den + tn * dx, y: p[1] * den + tn * dy, w: den };
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a < b ? b : a);
