import type { Point } from "../../src/core/geom/arc.ts";
import { type OffsetStep, offsetRingArea } from "../../src/core/geom/offset.ts";
import type { Num, Value, ValueObject } from "../lib/fixtures.ts";

const num = (v: Value | undefined) => Number((v as Num).num) / Number((v as Num).den);
const point = (v: Value | undefined): Point => [num((v as Value[])[0]), num((v as Value[])[1])];

export default (input: Value) => {
  const { steps, interior_left } = input as ValueObject;
  const parsed = (steps as Value[][]).map((s): OffsetStep => [point(s[0]), point(s[1]), num(s[2]), num(s[3])]);
  return { ok: offsetRingArea(parsed, interior_left === true) };
};
