import { GRID, toGrid } from "./arc.ts";
import type { IPoint, IRegion } from "./exact.ts";
import { cos, sin } from "./float.ts";

const HALF = BigInt(GRID / 2);

export function gridPoint(p: readonly [bigint, bigint]): IPoint {
  return [p[0] * BigInt(GRID), p[1] * BigInt(GRID)];
}

// The rectangle of a fixture or layout item (SPEC 4.12): width parallel to the front, depth along it,
// so at front_deg 270 the width runs along x. Quarter turns are exact on the grid. Other angles give
// irrational corners, which are rounded to the grid as arc points are (geom/arc.ts).
export function footprintRegion(
  center: readonly [bigint, bigint],
  widthMm: bigint,
  depthMm: bigint,
  frontDeg: bigint,
): IRegion {
  const [cx, cy] = gridPoint(center);
  const turn = (((frontDeg - 270n) % 360n) + 360n) % 360n;
  const corners: [bigint, bigint][] = [
    [-widthMm, -depthMm],
    [widthMm, -depthMm],
    [widthMm, depthMm],
    [-widthMm, depthMm],
  ];
  if (turn % 90n === 0n) {
    return [
      corners.map(([u, v]): IPoint => {
        let x = u * HALF;
        let y = v * HALF;
        for (let i = 0n; i < turn / 90n; i++) [x, y] = [-y, x];
        return [cx + x, cy + y];
      }),
    ];
  }
  const a = (Number(turn) * Math.PI) / 180;
  const c = cos(a);
  const s = sin(a);
  const [x0, y0] = [Number(center[0]), Number(center[1])];
  return [
    corners.map(([u, v]) => {
      const x = Number(u) / 2;
      const y = Number(v) / 2;
      return toGrid([x0 + x * c - y * s, y0 + x * s + y * c]);
    }),
  ];
}
