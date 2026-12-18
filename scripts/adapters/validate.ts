import { type Data, type DataMap, validate } from "../../src/core/index.ts";
import { put } from "../../src/core/evaluate/data.ts";
import { Rational } from "../../src/core/num/rational.ts";
import { DateValue, Num, type Value } from "../lib/fixtures.ts";
import { inputFields } from "./expr.ts";

export function toData(v: Value): Data {
  if (v instanceof Num) return v.den === 1n ? v.num : Rational.of(v.num, v.den);
  // A date is what PyYAML (YAML 1.1) made of an unquoted date. YAML 1.2 (SPEC 3.1, plan D13) reads the
  // same text as a string, which is what the TypeScript implementation validates.
  if (v instanceof DateValue) return v.iso;
  if (Array.isArray(v)) return v.map(toData);
  if (v !== null && typeof v === "object") {
    const out: { [key: string]: Data } = {};
    for (const [k, x] of Object.entries(v)) put(out, k, toData(x));
    return out;
  }
  return v;
}

export default (input: Value): unknown => {
  const { doc } = inputFields(input);
  const { items } = validate(toData(doc ?? null) as DataMap);
  return { ok: { items: items.map((i) => [i.severity, i.code, i.message]) } };
};
