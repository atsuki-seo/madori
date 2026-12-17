import { type IRing, isSimpleRing, regionWithin, twiceIntersectionArea } from "../../src/core/geom/exact.ts";
import { Num, type Value, type ValueObject } from "../lib/fixtures.ts";

const ring = (v: Value | undefined): IRing =>
  (v as Value[][]).map((p) => [(p[0] as Num).num, (p[1] as Num).num] as const);

// The fixture records shapely's tests (validate.py); the TypeScript implementation answers each with
// its exact counterpart: the intersection area as an exact fraction, overlap as area > 0 (SPEC 8.2),
// and containment in the closed polygon instead of a.buffer(0.5).contains(b).
export default (input: Value) => {
  const { a, b } = input as ValueObject;
  const ra = ring(a);
  const rb = ring(b);
  const [n, d] = twiceIntersectionArea([ra], [rb]);
  return {
    ok: {
      intersection_area: new Num(n, 2n * d),
      overlap: n > 0n,
      a_contains_b: regionWithin([rb], [ra]),
      a_valid: isSimpleRing(ra),
      b_valid: isSimpleRing(rb),
    },
  };
};
