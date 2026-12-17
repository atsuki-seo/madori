import type { RingVertex } from "../../src/core/geom/arc.ts";
import { ringSignedArea, spaceAreaMm2 } from "../../src/core/geom/area.ts";
import type { Num, Value, ValueObject } from "../lib/fixtures.ts";

const num = (v: Value | undefined) => Number((v as Num).num) / Number((v as Num).den);

export default (input: Value) => {
  const ring = ((input as ValueObject).ring as Value[][]).map((v): RingVertex => [num(v[0]), num(v[1]), num(v[2])]);
  return { ok: { signed_area: ringSignedArea(ring), area_mm2: spaceAreaMm2(ring) } };
};
