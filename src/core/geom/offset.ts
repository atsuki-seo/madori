// Net interior area (SPEC 9.2): each edge moved inward by half its wall thickness.
//
// 9.2 states the rule in prose; the numeric procedure (which intersection is the corner, the
// tolerances that decide "no intersection" and "the same line") follows the reference implementation
// (spec/tools/geom.py offset_ring), operation by operation, so that the doubles agree.

import { arcGeometry, type Point, type RingVertex } from "./arc.ts";
import { ringSignedArea } from "./area.ts";
import { atan2, cos, dist, hypot, pyMod, roundHalfUp, sin } from "./float.ts";

// One edge of a ring in walking order: from, to, sagitta in the walking direction (0 if straight),
// wall thickness in mm.
export type OffsetStep = readonly [p: Point, q: Point, sagitta: number, thickness: number];

type Curve =
  | { kind: "line"; p: Point; d: Point; t: number }
  | { kind: "arc"; c: Point; r: number; rot: 1 | -1; sag: number; t: number };

function intersectLines(p1: Point, d1: Point, p2: Point, d2: Point): Point[] {
  const cr = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(cr) < 1e-12) return [];
  const k = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / cr;
  return [[p1[0] + d1[0] * k, p1[1] + d1[1] * k]];
}

function intersectLineCircle(p: Point, d: Point, c: Point, r: number): Point[] {
  const fx = p[0] - c[0];
  const fy = p[1] - c[1];
  const a = d[0] * d[0] + d[1] * d[1];
  const b = 2 * (fx * d[0] + fy * d[1]);
  const cc = fx * fx + fy * fy - r * r;
  let disc = b * b - 4 * a * cc;
  if (disc < -1e-9 * Math.max(1, b * b)) return [];
  disc = Math.sqrt(Math.max(0, disc));
  return [(-b - disc) / (2 * a), (-b + disc) / (2 * a)].map((k): Point => [p[0] + d[0] * k, p[1] + d[1] * k]);
}

function intersectCircles(c1: Point, r1: number, c2: Point, r2: number): Point[] {
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const dd = hypot(dx, dy);
  if (dd < 1e-9 || dd > r1 + r2 + 1e-9 || dd < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + dd * dd) / (2 * dd);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const mx = c1[0] + (dx * a) / dd;
  const my = c1[1] + (dy * a) / dd;
  return [
    [mx + (dy * h) / dd, my - (dx * h) / dd],
    [mx - (dy * h) / dd, my + (dx * h) / dd],
  ];
}

function sameCurve(a: Curve, b: Curve): boolean {
  if (a.kind === "line" && b.kind === "line") {
    const cr = a.d[0] * b.d[1] - a.d[1] * b.d[0];
    const off = (b.p[0] - a.p[0]) * a.d[1] - (b.p[1] - a.p[1]) * a.d[0];
    return Math.abs(cr) < 1e-12 && Math.abs(off) < 1e-6 * hypot(a.d[0], a.d[1]);
  }
  if (a.kind === "arc" && b.kind === "arc") return dist(a.c, b.c) < 1e-6 && Math.abs(a.r - b.r) < 1e-6;
  return false;
}

function intersect(a: Curve, b: Curve): Point[] {
  if (a.kind === "line" && b.kind === "line") return intersectLines(a.p, a.d, b.p, b.d);
  if (a.kind === "line" && b.kind === "arc") return intersectLineCircle(a.p, a.d, b.c, b.r);
  if (a.kind === "arc" && b.kind === "line") return intersectLineCircle(b.p, b.d, a.c, a.r);
  if (a.kind === "arc" && b.kind === "arc") return intersectCircles(a.c, a.r, b.c, b.r);
  return [];
}

function project(curve: Curve, n: Point): Point {
  if (curve.kind === "line") {
    const { p, d } = curve;
    const k = ((n[0] - p[0]) * d[0] + (n[1] - p[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1]);
    return [p[0] + d[0] * k, p[1] + d[1] * k];
  }
  const { c, r } = curve;
  const len = dist(n, c);
  return [c[0] + ((n[0] - c[0]) * r) / len, c[1] + ((n[1] - c[1]) * r) / len];
}

function offsetCurves(steps: readonly OffsetStep[], interiorLeft: boolean): Curve[] {
  return steps.map(([p, q, sag, t]): Curve => {
    if (!sag) {
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const len = hypot(dx, dy);
      const [nx, ny] = interiorLeft ? [-dy / len, dx / len] : [dy / len, -dx / len];
      return { kind: "line", p: [p[0] + (nx * t) / 2, p[1] + (ny * t) / 2], d: [dx, dy], t };
    }
    const g = arcGeometry(p, q, sag);
    const towardInterior = sag > 0 === interiorLeft;
    return { kind: "arc", c: [g.cx, g.cy], r: towardInterior ? g.r + t / 2 : g.r - t / 2, rot: g.dir, sag, t };
  });
}

function corners(steps: readonly OffsetStep[], curves: Curve[]): { starts: Point[]; ends: Point[] } {
  const n = steps.length;
  const starts: Point[] = new Array(n);
  const ends: Point[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = (i + n - 1) % n;
    const a = curves[prev]!;
    const b = curves[i]!;
    const node = steps[i]![0];
    const pts = sameCurve(a, b) ? [] : intersect(a, b);
    let best: Point | undefined;
    for (const p of pts) if (best === undefined || dist(p, node) < dist(best, node)) best = p;
    if (best !== undefined && dist(best, node) <= Math.max(a.t + b.t, 1e-6)) {
      ends[prev] = best;
      starts[i] = best;
    } else {
      ends[prev] = project(a, node);
      starts[i] = project(b, node);
    }
  }
  return { starts, ends };
}

export function offsetRingArea(
  steps: readonly OffsetStep[],
  interiorLeft: boolean,
): { area: number; outline: Point[] } {
  const curves = offsetCurves(steps, interiorLeft);
  const { starts, ends } = corners(steps, curves);
  const poly = curves.flatMap((_, i) => [starts[i]!, ends[i]!]);
  let area = 0;
  poly.forEach(([x1, y1], i) => {
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    area += (x1 * y2 - x2 * y1) / 2;
  });
  const outline: Point[] = [];
  curves.forEach((c, i) => {
    const s = starts[i]!;
    const e = ends[i]!;
    outline.push(s);
    if (c.kind === "arc") {
      const as = atan2(s[1] - c.c[1], s[0] - c.c[0]);
      const ae = atan2(e[1] - c.c[1], e[0] - c.c[0]);
      const th = pyMod((ae - as) * c.rot, 2 * Math.PI);
      const seg = ((c.r * c.r) / 2) * (th - sin(th));
      area -= c.sag > 0 ? seg : -seg;
      const k = Math.max(4, Math.trunc(th / 0.02));
      for (let j = 1; j < k; j++) {
        const a = as + (c.rot * th * j) / k;
        outline.push([c.c[0] + c.r * cos(a), c.c[1] + c.r * sin(a)]);
      }
    }
    outline.push(e);
  });
  return { area: Math.abs(area), outline };
}

// One edge of a space's ring in walking order, with its wall thickness; `undefined` when unknown
// (a railing, or a wall without thickness_mm).
export type InteriorEdge = readonly [vertex: RingVertex, thickness: number | undefined];

export type NetInteriorArea =
  | { ok: true; mm2: number; outlines: Point[][] }
  | { ok: false; ring: number; edge: number };

// SPEC 9.2: the outer boundary moves inward, holes move away from the hole (toward the space). Any
// edge of unknown thickness leaves the area uncomputed (9.2 item 4, DRV-01); the result names it.
export function netInteriorArea(rings: readonly (readonly InteriorEdge[])[]): NetInteriorArea {
  let total = 0;
  const outlines: Point[][] = [];
  for (const [ri, ring] of rings.entries()) {
    const steps: OffsetStep[] = [];
    for (const [ei, [[x, y, sag], t]] of ring.entries()) {
      if (t === undefined) return { ok: false, ring: ri, edge: ei };
      const [nx, ny] = ring[(ei + 1) % ring.length]![0];
      steps.push([[x, y], [nx, ny], sag, t]);
    }
    const ccw = ringSignedArea(ring.map(([v]) => v)) > 0;
    const { area, outline } = offsetRingArea(steps, ri === 0 ? ccw : !ccw);
    total += ri === 0 ? area : -area;
    outlines.push(outline);
  }
  return { ok: true, mm2: roundHalfUp(total), outlines };
}
