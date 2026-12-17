import { type Point, pointAlong } from "./arc.ts";
import { atan2, degrees, pyMod } from "./float.ts";

export type Rotation = 0 | 90 | 180 | 270;

function rotateQuarterTurns(x: number, y: number, rotationDeg: Rotation): [number, number] {
  for (let i = 0; i < rotationDeg / 90; i++) [x, y] = [-y, x];
  return [x, y];
}

// Mirror (x -> -x), then rotate counter-clockwise, then translate by `at`. Rotations are quarter turns,
// so integer coordinates stay integers.
export function transformPoint(p: Point, mirror: boolean, rotationDeg: Rotation, at: Point = [0, 0]): Point {
  const [x, y] = rotateQuarterTurns(mirror ? -p[0] : p[0], p[1], rotationDeg);
  return [x + at[0], y + at[1]];
}

// Mirroring reverses which side of from -> to the arc bulges to; rotating does not.
export function transformSagitta(sagitta: number, mirror: boolean): number {
  return mirror ? -sagitta : sagitta;
}

// A fixture's facing direction (degrees counter-clockwise from +x): mirroring maps θ to 180° − θ,
// rotating adds the rotation. The result is in [0, 360).
export function transformFrontDeg(frontDeg: number, mirror: boolean, rotationDeg: Rotation): number {
  return pyMod((mirror ? 180 - frontDeg : frontDeg) + rotationDeg, 360);
}

// Quarter turns by swapping and negating, not cos/sin of the angle as the reference does (its
// cos(pi/2) = 6e-17 tilts axis-aligned vectors), so the result is the mathematical one (SPEC 3.6).
export function transformVector(v: Point, mirror: boolean, rotationDeg: Rotation): Point {
  return rotateQuarterTurns(mirror ? -v[0] : v[0], v[1], rotationDeg);
}

// The unit normal at arc length s along an edge that points away from the space; `spaceOnLeft` says
// whether the space lies to the left of from -> to (SPEC 9.5 "outward").
export function outwardNormal(p: Point, q: Point, sagitta: number, s: number, spaceOnLeft: boolean): [Point, Point] {
  const [pt, [tx, ty]] = pointAlong(p, q, sagitta, s);
  return [pt, spaceOnLeft ? [ty, -tx] : [-ty, tx]];
}

// True bearing in degrees, [0, 360): the angle of v clockwise from +y, minus north_deg (SPEC 3.3, 9.5).
export function bearingDeg(v: Point, northDeg: number): number {
  return pyMod(degrees(atan2(v[0], v[1])) - northDeg, 360);
}

const DIR8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Dir8 = (typeof DIR8)[number];

// Eight directions in 45° sectors centred on N; a boundary belongs to the clockwise side (SPEC 9.5).
export function dir8(bearing: number): Dir8 {
  return DIR8[Math.floor(pyMod(bearing + 22.5, 360) / 45)]!;
}
