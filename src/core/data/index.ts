import type { Value } from "../expr/value.ts";
import { Rational } from "../num/rational.ts";

// Document data, as JSON holds it (SPEC 3.1). Integers are bigint; every other number is a Rational
// whose denominator is not 1, so each number has exactly one representation.
export type Data = null | boolean | string | bigint | Rational | readonly Data[] | DataMap;
export interface DataMap {
  readonly [key: string]: Data;
}
export type MutableDataMap = { [key: string]: Data };

export function dataNumber(r: Rational): bigint | Rational {
  return r.isInteger() ? r.num : r;
}

export function isDataMap(d: Data | undefined): d is DataMap {
  return typeof d === "object" && d !== null && !Array.isArray(d) && !(d instanceof Rational);
}

// Plain assignment of "__proto__" would replace the prototype instead of adding a key.
export function put<T>(o: { [key: string]: T }, key: string, value: T): void {
  Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });
}

export function valueToData(v: Value): Data {
  if (v instanceof Rational) return dataNumber(v);
  if (Array.isArray(v)) return v.map(valueToData);
  if (v !== null && typeof v === "object") {
    const out: MutableDataMap = {};
    for (const [k, x] of Object.entries(v)) put(out, k, valueToData(x));
    return out;
  }
  return v as Value & Data;
}

export function dataToValue(d: Data): Value {
  if (typeof d === "bigint") return Rational.of(d);
  if (Array.isArray(d)) return d.map(dataToValue);
  if (isDataMap(d)) {
    const out: { [key: string]: Value } = {};
    for (const [k, x] of Object.entries(d)) put(out, k, dataToValue(x));
    return out;
  }
  return d as Data & Value;
}

// Counted as `yamlDepth` in evaluate/load.ts counts a file, so that a document within the limit can be read back.
export function dataDepth(d: Data): number {
  let deepest = 0;
  const pending: [Data, number][] = [[d, 1]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [x, depth] = next;
    if (!Array.isArray(x) && !isDataMap(x)) continue;
    if (depth > deepest) deepest = depth;
    for (const v of Array.isArray(x) ? x : Object.values(x)) pending.push([v, depth + 1]);
  }
  return deepest;
}
