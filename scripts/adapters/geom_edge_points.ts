import { edgePoints, type Point } from "../../src/core/geom/arc.ts";
import type { Num, Value, ValueObject } from "../lib/fixtures.ts";

const num = (v: Value | undefined) => Number((v as Num).num) / Number((v as Num).den);
const point = (v: Value | undefined): Point => [num((v as Value[])[0]), num((v as Value[])[1])];

export default (input: Value) => {
  const { p, q, sagitta, arc_tol_mm } = input as ValueObject;
  return { ok: edgePoints(point(p), point(q), num(sagitta), num(arc_tol_mm)) };
};
