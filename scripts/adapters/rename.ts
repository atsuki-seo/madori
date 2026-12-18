import { renameFragment } from "../../src/core/evaluate/components.ts";
import type { Data, DataMap } from "../../src/core/index.ts";
import { Rational } from "../../src/core/num/rational.ts";
import { DateValue, Num, type Value } from "../lib/fixtures.ts";
import { fromData } from "./evaluate.ts";
import { inputFields } from "./expr.ts";

export function toData(v: Value): Data {
  if (v instanceof Num) return v.den === 1n ? v.num : Rational.of(v.num, v.den);
  if (v instanceof DateValue) throw new Error(`a ${v.type} is not document data`);
  if (Array.isArray(v)) return v.map(toData);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toData(x)]));
  return v;
}

export default (input: Value): unknown => {
  const { fragment, prefix } = inputFields(input);
  if (typeof prefix !== "string") throw new Error("prefix is not a string");
  return { ok: fromData(renameFragment(toData(fragment ?? null) as DataMap, prefix)) };
};
