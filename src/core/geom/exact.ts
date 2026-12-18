// SPEC 8.2 decides containment and overlap on integer-coordinate polygons, so this file uses bigint
// arithmetic only (no floating point, goal G-MD-EXACT).

import { boxesMeet, boxOf } from "./box.ts";

export type IPoint = readonly [x: bigint, y: bigint];
// A closed ring without the closing point.
export type IRing = readonly IPoint[];
// The first ring is the outer boundary, the rest are holes. Either orientation is accepted.
export type IRegion = readonly IRing[];

export type Location = "inside" | "boundary" | "outside";

interface Q {
  readonly n: bigint;
  readonly d: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function q(n: bigint, d: bigint): Q {
  if (d < 0n) [n, d] = [-n, -d];
  const g = gcd(n, d);
  return g > 1n ? { n: n / g, d: d / g } : { n, d };
}

const ZERO: Q = { n: 0n, d: 1n };
const ONE: Q = { n: 1n, d: 1n };

function qAdd(a: Q, b: Q): Q {
  return q(a.n * b.d + b.n * a.d, a.d * b.d);
}

function qCmp(a: Q, b: Q): number {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
}

function sign(v: bigint): -1 | 0 | 1 {
  return v < 0n ? -1 : v > 0n ? 1 : 0;
}

function cross(ax: bigint, ay: bigint, bx: bigint, by: bigint): bigint {
  return ax * by - ay * bx;
}

export function orientation(a: IPoint, b: IPoint, c: IPoint): -1 | 0 | 1 {
  return sign(cross(b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]));
}

export function twiceSignedArea(ring: IRing): bigint {
  let s = 0n;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]!;
    const r = ring[(i + 1) % ring.length]!;
    s += p[0] * r[1] - r[0] * p[1];
  }
  return s;
}

// A point with rational coordinates (x / w, y / w), w > 0: midpoints of split segments.
interface HPoint {
  readonly x: bigint;
  readonly y: bigint;
  readonly w: bigint;
}

function homogeneous(p: IPoint): HPoint {
  return { x: p[0], y: p[1], w: 1n };
}

function onSegment(p: HPoint, a: IPoint, b: IPoint): boolean {
  const o = cross(b[0] - a[0], b[1] - a[1], p.x - a[0] * p.w, p.y - a[1] * p.w);
  if (o !== 0n) return false;
  const [minX, maxX] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
  const [minY, maxY] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
  return minX * p.w <= p.x && p.x <= maxX * p.w && minY * p.w <= p.y && p.y <= maxY * p.w;
}

function locateInRing(p: HPoint, ring: IRing): Location {
  let winding = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    if (onSegment(p, a, b)) return "boundary";
    const side = sign(cross(b[0] - a[0], b[1] - a[1], p.x - a[0] * p.w, p.y - a[1] * p.w));
    if (a[1] * p.w <= p.y) {
      if (b[1] * p.w > p.y && side > 0) winding++;
    } else if (b[1] * p.w <= p.y && side < 0) {
      winding--;
    }
  }
  return winding !== 0 ? "inside" : "outside";
}

function locateH(p: HPoint, region: IRegion): Location {
  const outer = locateInRing(p, region[0]!);
  if (outer !== "inside") return outer;
  for (const hole of region.slice(1)) {
    const h = locateInRing(p, hole);
    if (h === "boundary") return "boundary";
    if (h === "inside") return "outside";
  }
  return "inside";
}

export function locatePoint(p: IPoint, region: IRegion): Location {
  return locateH(homogeneous(p), region);
}

function edgesOf(region: IRegion): [IPoint, IPoint][] {
  const out: [IPoint, IPoint][] = [];
  for (const ring of region) {
    for (let i = 0; i < ring.length; i++) out.push([ring[i]!, ring[(i + 1) % ring.length]!]);
  }
  return out;
}

function splitParameters(p: IPoint, r: IPoint, other: [IPoint, IPoint][]): Q[] {
  const dx = r[0] - p[0];
  const dy = r[1] - p[1];
  const ts: Q[] = [ZERO, ONE];
  const push = (t: Q) => {
    if (qCmp(t, ZERO) > 0 && qCmp(t, ONE) < 0) ts.push(t);
  };
  for (const [c, e] of other) {
    const ex = e[0] - c[0];
    const ey = e[1] - c[1];
    const cx = c[0] - p[0];
    const cy = c[1] - p[1];
    const den = cross(dx, dy, ex, ey);
    if (den !== 0n) {
      const t = q(cross(cx, cy, ex, ey), den);
      const u = q(cross(cx, cy, dx, dy), den);
      if (qCmp(u, ZERO) >= 0 && qCmp(u, ONE) <= 0) push(t);
    } else if (cross(dx, dy, cx, cy) === 0n) {
      const len2 = dx * dx + dy * dy;
      push(q(cx * dx + cy * dy, len2));
      push(q((e[0] - p[0]) * dx + (e[1] - p[1]) * dy, len2));
    }
  }
  ts.sort(qCmp);
  return ts.filter((t, i) => i === 0 || qCmp(t, ts[i - 1]!) !== 0);
}

function pointAt(p: IPoint, r: IPoint, t: Q): HPoint {
  return { x: p[0] * t.d + t.n * (r[0] - p[0]), y: p[1] * t.d + t.n * (r[1] - p[1]), w: t.d };
}

function midpoint(a: Q, b: Q): Q {
  return q(a.n * b.d + b.n * a.d, 2n * a.d * b.d);
}

function* pieces(region: IRegion, other: IRegion) {
  const otherEdges = edgesOf(other);
  for (const [p, r] of edgesOf(region)) {
    const ts = splitParameters(p, r, otherEdges);
    for (let i = 1; i < ts.length; i++) {
      const t0 = ts[i - 1]!;
      const t1 = ts[i]!;
      const m = pointAt(p, r, midpoint(t0, t1));
      yield { p, r, t0, t1, mid: m, where: locateH(m, other), otherEdges };
    }
  }
}

function orient(region: IRegion): IRegion {
  return region.map((ring, i) => {
    const ccw = twiceSignedArea(ring) > 0n;
    return ccw === (i === 0) ? ring : [...ring].reverse();
  });
}

function sameDirectionEdge(m: HPoint, p: IPoint, r: IPoint, edges: [IPoint, IPoint][]): boolean {
  for (const [c, e] of edges) {
    if (onSegment(m, c, e)) return (r[0] - p[0]) * (e[0] - c[0]) + (r[1] - p[1]) * (e[1] - c[1]) > 0n;
  }
  return false;
}

// Twice the area of the intersection of two regions, as an exact fraction [numerator, denominator].
//
// The boundary of A ∩ B is the part of ∂A inside B, the part of ∂B inside A, and the boundary pieces
// the two share with the same direction (both regions on the same side). Integrating x dy - y dx over
// those pieces (Green's theorem) gives the area. A piece of edge p -> r from t0 to t1 contributes
// cross(p, r) * (t1 - t0).
export function twiceIntersectionArea(a: IRegion, b: IRegion): [bigint, bigint] {
  const ra = orient(a);
  const rb = orient(b);
  let sum = ZERO;
  const take = (p: IPoint, r: IPoint, t0: Q, t1: Q) => {
    const dt = q(t1.n * t0.d - t0.n * t1.d, t0.d * t1.d);
    sum = qAdd(sum, q(cross(p[0], p[1], r[0], r[1]) * dt.n, dt.d));
  };
  for (const s of pieces(ra, rb)) {
    if (s.where === "inside" || (s.where === "boundary" && sameDirectionEdge(s.mid, s.p, s.r, s.otherEdges))) {
      take(s.p, s.r, s.t0, s.t1);
    }
  }
  for (const s of pieces(rb, ra)) {
    if (s.where === "inside") take(s.p, s.r, s.t0, s.t1);
  }
  return [sum.n, sum.d];
}

// SPEC 8.2: regions overlap only when their intersection has positive area; touching is not overlap.
export function overlaps(a: IRegion, b: IRegion): boolean {
  const ba = boxOf(a);
  const bb = boxOf(b);
  if (ba !== undefined && bb !== undefined && !boxesMeet(ba, bb, true)) return false;
  return twiceIntersectionArea(a, b)[0] > 0n;
}

// Whether `inner` lies in the closed region `outer` (touching the boundary from inside is allowed).
// Both are regular closed sets, so inclusion is equivalent to area(inner ∩ outer) = area(inner).
export function regionWithin(inner: IRegion, outer: IRegion): boolean {
  const [n, d] = twiceIntersectionArea(inner, outer);
  const own = orient(inner).reduce((s, ring) => s + twiceSignedArea(ring), 0n);
  return n === own * d;
}

export function segmentWithin(p: IPoint, r: IPoint, region: IRegion): boolean {
  if (locatePoint(p, region) === "outside" || locatePoint(r, region) === "outside") return false;
  const ts = splitParameters(p, r, edgesOf(region));
  for (let i = 1; i < ts.length; i++) {
    if (locateH(pointAt(p, r, midpoint(ts[i - 1]!, ts[i]!)), region) === "outside") return false;
  }
  return true;
}

// A simple ring: at least 3 points, nonzero area, and edges meet only at the shared point of
// neighboring edges (no self-intersection, self-touching, repeated point, or doubling back).
export function isSimpleRing(ring: IRing): boolean {
  const n = ring.length;
  if (n < 3 || twiceSignedArea(ring) === 0n) return false;
  const edge = (i: number): [IPoint, IPoint] => [ring[i]!, ring[(i + 1) % n]!];
  for (let i = 0; i < n; i++) {
    const [a, b] = edge(i);
    if (a[0] === b[0] && a[1] === b[1]) return false;
    for (let j = i + 1; j < n; j++) {
      const [c, d] = edge(j);
      if (j === i + 1 || (i === 0 && j === n - 1)) {
        // Neighbors share one point; they must not run back over each other.
        const [shared, x, y] = j === i + 1 ? [b, a, d] : [a, b, c];
        const dot = (x[0] - shared[0]) * (y[0] - shared[0]) + (x[1] - shared[1]) * (y[1] - shared[1]);
        if (orientation(shared, x, y) === 0 && dot > 0n) return false;
      } else if (segmentsTouch(a, b, c, d)) {
        return false;
      }
    }
  }
  return true;
}

// A polygon with holes as OGC (and shapely's is_valid) defines it: simple rings, holes inside the outer
// ring with interiors disjoint from each other, and rings that touch only at points. A hole set that
// splits the interior by touching at several points is not detected.
export function isValidRegion(region: IRegion): boolean {
  if (region.length === 0 || !region.every(isSimpleRing)) return false;
  const [outer, ...holes] = region as [IRing, ...IRing[]];
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i]!;
    if (!regionWithin([h], [outer]) || shareSegment(h, outer)) return false;
    for (const g of holes.slice(i + 1)) {
      if (overlaps([h], [g]) || shareSegment(h, g)) return false;
    }
  }
  return true;
}

function shareSegment(a: IRing, b: IRing): boolean {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (collinearOverlap(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!)) return true;
    }
  }
  return false;
}

function collinearOverlap(a: IPoint, b: IPoint, c: IPoint, d: IPoint): boolean {
  if (orientation(a, b, c) !== 0 || orientation(a, b, d) !== 0) return false;
  const k = a[0] !== b[0] ? 0 : 1;
  const lo = (x: bigint, y: bigint) => (x < y ? x : y);
  const hi = (x: bigint, y: bigint) => (x < y ? y : x);
  return hi(lo(a[k], b[k]), lo(c[k], d[k])) < lo(hi(a[k], b[k]), hi(c[k], d[k]));
}

function segmentsTouch(a: IPoint, b: IPoint, c: IPoint, d: IPoint): boolean {
  if (orientation(a, b, c) * orientation(a, b, d) < 0 && orientation(c, d, a) * orientation(c, d, b) < 0) {
    return true;
  }
  return (
    onSegment(homogeneous(c), a, b) ||
    onSegment(homogeneous(d), a, b) ||
    onSegment(homogeneous(a), c, d) ||
    onSegment(homogeneous(b), c, d)
  );
}
