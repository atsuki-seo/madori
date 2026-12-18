// Whether the strip just to the left of a segment lies in a union of regions (BLD-08: the open side of a
// common area's virtual boundary is covered by units). SPEC 8.2 decides geometry on integer polygons, so
// this file, like exact.ts, uses bigint arithmetic only.

import { boxesMeet, boxIndex, boxOf } from "./box.ts";
import type { IPoint, IRegion, IRing } from "./exact.ts";

interface Q {
  readonly n: bigint;
  readonly d: bigint;
}

// A point (x / w, y / w) with w > 0.
interface HPoint {
  readonly x: bigint;
  readonly y: bigint;
  readonly w: bigint;
}

type Edge = readonly [IPoint, IPoint];

const cross = (ax: bigint, ay: bigint, bx: bigint, by: bigint) => ax * by - ay * bx;

function q(n: bigint, d: bigint): Q {
  return d < 0n ? { n: -n, d: -d } : { n, d };
}

const qCmp = (a: Q, b: Q) => {
  const l = a.n * b.d;
  const r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
};

const ZERO: Q = { n: 0n, d: 1n };
const ONE: Q = { n: 1n, d: 1n };

function twiceArea(ring: IRing): bigint {
  let s = 0n;
  ring.forEach((p, i) => {
    const r = ring[(i + 1) % ring.length]!;
    s += p[0] * r[1] - r[0] * p[1];
  });
  return s;
}

// Outer ring counter-clockwise and holes clockwise, so every region lies to the left of its edges.
function orientedEdges(region: IRegion): Edge[] {
  const out: Edge[] = [];
  region.forEach((ring, i) => {
    const r = (twiceArea(ring) > 0n) === (i === 0) ? ring : [...ring].reverse();
    r.forEach((p, k) => out.push([p, r[(k + 1) % r.length]!]));
  });
  return out;
}

function onEdge(m: HPoint, [a, b]: Edge): boolean {
  if (cross(b[0] - a[0], b[1] - a[1], m.x - a[0] * m.w, m.y - a[1] * m.w) !== 0n) return false;
  const [x0, x1] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
  const [y0, y1] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
  return x0 * m.w <= m.x && m.x <= x1 * m.w && y0 * m.w <= m.y && m.y <= y1 * m.w;
}

// Nonzero winding number of the oriented edges around a point on none of them.
function inside(m: HPoint, edges: readonly Edge[]): boolean {
  let winding = 0;
  for (const [a, b] of edges) {
    const side = cross(b[0] - a[0], b[1] - a[1], m.x - a[0] * m.w, m.y - a[1] * m.w);
    if (a[1] * m.w <= m.y) {
      if (b[1] * m.w > m.y && side > 0n) winding++;
    } else if (b[1] * m.w <= m.y && side < 0n) {
      winding--;
    }
  }
  return winding !== 0;
}

// The parameters in [0, 1] where p -> r meets any edge, sorted and without repeats.
function splits(p: IPoint, r: IPoint, edges: readonly Edge[]): Q[] {
  const dx = r[0] - p[0];
  const dy = r[1] - p[1];
  const ts: Q[] = [ZERO, ONE];
  const push = (t: Q) => {
    if (qCmp(t, ZERO) > 0 && qCmp(t, ONE) < 0) ts.push(t);
  };
  for (const [c, e] of edges) {
    const ex = e[0] - c[0];
    const ey = e[1] - c[1];
    const cx = c[0] - p[0];
    const cy = c[1] - p[1];
    const den = cross(dx, dy, ex, ey);
    if (den !== 0n) {
      const u = q(cross(cx, cy, dx, dy), den);
      if (qCmp(u, ZERO) >= 0 && qCmp(u, ONE) <= 0) push(q(cross(cx, cy, ex, ey), den));
    } else if (cross(dx, dy, cx, cy) === 0n) {
      const len2 = dx * dx + dy * dy;
      push(q(cx * dx + cy * dy, len2));
      push(q((e[0] - p[0]) * dx + (e[1] - p[1]) * dy, len2));
    }
  }
  ts.sort(qCmp);
  return ts.filter((t, i) => i === 0 || qCmp(t, ts[i - 1]!) !== 0);
}

// Every piece of p -> r between two consecutive crossings with the regions' edges is decided at its
// midpoint: covered when the midpoint is inside a region, or lies on an edge of a region that runs the
// same way (the region is then on the piece's left, since regions lie left of their oriented edges).
// A midpoint outside a region's box is neither inside the region nor on its edges, so only the regions
// whose box holds the midpoint are tested.
export function coveredOnLeft(p: IPoint, r: IPoint, regions: readonly IRegion[]): boolean {
  const seg = boxOf([[p, r]])!;
  const near = regions.flatMap((region) => {
    const box = boxOf(region);
    return box !== undefined && boxesMeet(box, seg, false) ? [{ box, edges: orientedEdges(region) }] : [];
  });
  const holding = boxIndex(near, (n) => n.box);
  const ts = splits(p, r, near.flatMap((n) => n.edges));
  const dx = r[0] - p[0];
  const dy = r[1] - p[1];
  for (let i = 1; i < ts.length; i++) {
    const a = ts[i - 1]!;
    const b = ts[i]!;
    const t = q(a.n * b.d + b.n * a.d, 2n * a.d * b.d);
    const m: HPoint = { x: p[0] * t.d + t.n * dx, y: p[1] * t.d + t.n * dy, w: t.d };
    const covered = holding(m.x, m.y, m.w).some(({ edges }) => {
      const on = edges.find((e) => onEdge(m, e));
      if (on === undefined) return inside(m, edges);
      return dx * (on[1][0] - on[0][0]) + dy * (on[1][1] - on[0][1]) > 0n;
    });
    if (!covered) return false;
  }
  return true;
}
