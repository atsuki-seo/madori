import { type RingVertex, segmentArea } from "./arc.ts";
import { twiceSignedArea } from "./exact.ts";
import { roundHalfUp } from "./float.ts";

function twiceChordArea(ring: readonly RingVertex[]): bigint {
  return twiceSignedArea(ring.map(([x, y]) => [BigInt(x), BigInt(y)] as const));
}

const hasArc = (ring: readonly RingVertex[]) => ring.some(([, , s]) => s !== 0);

// Signed area in mm² (counter-clockwise positive), in double precision: the chord polygon's area,
// then each arc's segment area subtracted when it bulges left, added when it bulges right (SPEC 9.1).
export function ringSignedArea(ring: readonly RingVertex[]): number {
  let area = Number(twiceChordArea(ring)) / 2;
  ring.forEach(([x, y, sagitta], i) => {
    if (!sagitta) return;
    const [nx, ny] = ring[(i + 1) % ring.length]!;
    const seg = segmentArea([x, y], [nx, ny], sagitta);
    area -= sagitta > 0 ? seg : -seg;
  });
  return area;
}

const halfRoundedUp = (v: bigint) => (v + 1n) / 2n;

const abs = (v: bigint) => (v < 0n ? -v : v);

// The area of a space in mm², rounded half up (SPEC 9.1, 3.6). With straight edges only, it is exact:
// the integer twice-area of the outer boundary minus those of the holes, halved and rounded. With arcs,
// it is computed in double precision and rounded at the end.
export function spaceAreaMm2(outer: readonly RingVertex[], holes: readonly (readonly RingVertex[])[] = []): number {
  const rings = [outer, ...holes];
  if (!rings.some(hasArc)) {
    const twice = rings.reduce((s, ring, i) => s + (i === 0 ? 1n : -1n) * abs(twiceChordArea(ring)), 0n);
    return Number(halfRoundedUp(twice));
  }
  let a = Math.abs(ringSignedArea(outer));
  for (const h of holes) a -= Math.abs(ringSignedArea(h));
  return roundHalfUp(a);
}
