import { transformFragment } from "../../src/core/evaluate/components.ts";
import type { Rotation } from "../../src/core/geom/transform.ts";
import type { DataMap } from "../../src/core/index.ts";
import { Rational } from "../../src/core/num/rational.ts";
import { Num, type Value } from "../lib/fixtures.ts";
import { fromData } from "./evaluate.ts";
import { inputFields } from "./expr.ts";
import { toData } from "./rename.ts";

const rational = (v: Value | undefined): Rational => {
  if (!(v instanceof Num)) throw new Error("not a number");
  return Rational.of(v.num, v.den);
};

export default (input: Value): unknown => {
  const { fragment, at, rotation_deg, mirror } = inputFields(input);
  if (!Array.isArray(at) || at.length !== 2) throw new Error("at is not a point");
  if (typeof mirror !== "boolean") throw new Error("mirror is not a boolean");
  const rotation = Number(rational(rotation_deg).num) as Rotation;
  const out = transformFragment(toData(fragment ?? null) as DataMap, [rational(at[0]), rational(at[1])], rotation, mirror);
  return { ok: fromData(out) };
};
