// Arc edges (SPEC 4.2): a sagitta that is positive when the arc bulges to the left of from -> to.

import { LIMITS } from "../expr/limits.ts";
import type { IPoint } from "./exact.ts";
import { acos, asin, atan2, cos, hypot, sin } from "./float.ts";

export type Point = readonly [x: number, y: number];

interface ArcGeometry {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly a1: number;
  // +1 counter-clockwise, -1 clockwise, walking from `from` to `to`.
  readonly dir: 1 | -1;
  readonly theta: number;
}

// The operation order follows the reference implementation (spec/tools/geom.py) so that the doubles
// agree; SPEC 3.6 leaves the double-precision procedure open.
export function arcGeometry(p: Point, q: Point, sagitta: number): ArcGeometry {
  const [x1, y1] = p;
  const [x2, y2] = q;
  const chord = hypot(x2 - x1, y2 - y1);
  const h = Math.abs(sagitta);
  const r = ((chord * chord) / 4 + h * h) / (2 * h);
  const ux = (x2 - x1) / chord;
  const uy = (y2 - y1) / chord;
  const sgn = sagitta > 0 ? 1 : -1;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const cx = mx + -uy * sgn * (h - r);
  const cy = my + ux * sgn * (h - r);
  let theta = 2 * asin(Math.min(1, chord / (2 * r)));
  if (h > chord / 2) theta = 2 * Math.PI - theta;
  const a1 = atan2(y1 - cy, x1 - cx);
  return { cx, cy, r, a1, dir: sagitta > 0 ? -1 : 1, theta };
}

export function edgeLength(p: Point, q: Point, sagitta: number): number {
  if (!sagitta) return hypot(q[0] - p[0], q[1] - p[1]);
  const g = arcGeometry(p, q, sagitta);
  return g.r * g.theta;
}

export function pointAlong(p: Point, q: Point, sagitta: number, s: number): [Point, Point] {
  if (!sagitta) {
    const len = hypot(q[0] - p[0], q[1] - p[1]);
    const ux = (q[0] - p[0]) / len;
    const uy = (q[1] - p[1]) / len;
    return [
      [p[0] + ux * s, p[1] + uy * s],
      [ux, uy],
    ];
  }
  const g = arcGeometry(p, q, sagitta);
  const a = g.a1 + (g.dir * s) / g.r;
  return [
    [g.cx + g.r * cos(a), g.cy + g.r * sin(a)],
    [-sin(a) * g.dir, cos(a) * g.dir],
  ];
}

export function segmentArea(p: Point, q: Point, sagitta: number): number {
  const g = arcGeometry(p, q, sagitta);
  return ((g.r * g.r) / 2) * (g.theta - sin(g.theta));
}

const ARC_TOL_MM = 0.5;

// The polyline from p to q (both exact) whose chords deviate from the arc by at most `tolMm`
// (SPEC 8.2): n equal angular steps, each at most 2 acos(1 - tol / r), which bounds the sagitta of
// every chord by tol. At least 4 steps, as in the reference implementation.
export function edgePoints(p: Point, q: Point, sagitta: number, tolMm = ARC_TOL_MM): Point[] {
  if (!sagitta) return [p, q];
  const g = arcGeometry(p, q, sagitta);
  const step = g.r > tolMm ? 2 * acos(Math.max(-1, 1 - tolMm / g.r)) : g.theta;
  // A radius large enough rounds 1 - tolMm / r to 1 and the step to 0; a large half circle needs millions
  // of points. Both are capped, so such an arc is approximated more coarsely than SPEC 8.2 asks.
  const n = Math.min(LIMITS.arcPoints, Math.max(4, Math.ceil(g.theta / step)));
  const pts: Point[] = [p];
  for (let i = 1; i < n; i++) {
    const a = g.a1 + (g.dir * g.theta * i) / n;
    pts.push([g.cx + g.r * cos(a), g.cy + g.r * sin(a)]);
  }
  pts.push(q);
  return pts;
}

// Exact tests (exact.ts) run on integer points. Points on an arc approximation are irrational, so they
// are rounded to a grid of 1/GRID mm, and every coordinate, including the integer nodes, is scaled by
// GRID. Rounding moves a point by at most sqrt(2) / (2 GRID) < 0.0007 mm, so approximating with
// EXACT_ARC_TOL_MM = 0.5 - 1/GRID keeps the polyline within 0.5 mm of the arc (SPEC 8.2).
export const GRID = 1024;
export const EXACT_ARC_TOL_MM = 0.5 - 1 / GRID;

export function toGrid(p: Point): IPoint {
  return [BigInt(Math.round(p[0] * GRID)), BigInt(Math.round(p[1] * GRID))];
}

// The approximated edge on the grid, from p to q inclusive. The polyline is computed from the
// lexicographically smaller endpoint, so the two spaces on either side of an arc edge (which walk it in
// opposite directions) get exactly the same points and only touch.
export function gridEdgePoints(p: Point, q: Point, sagitta: number): IPoint[] {
  const reversed = q[0] < p[0] || (q[0] === p[0] && q[1] < p[1]);
  const pts = reversed
    ? edgePoints(q, p, -sagitta, EXACT_ARC_TOL_MM).reverse()
    : edgePoints(p, q, sagitta, EXACT_ARC_TOL_MM);
  return pts.map(toGrid);
}

export function gridRing(ring: readonly RingVertex[]): IPoint[] {
  const out: IPoint[] = [];
  ring.forEach(([x, y, sagitta], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length]!;
    out.push(...gridEdgePoints([x, y], [nx, ny], sagitta).slice(0, -1));
  });
  return out;
}

// A ring vertex and the sagitta of the edge to the next vertex (0 for a straight edge).
export type RingVertex = readonly [x: number, y: number, sagitta: number];
