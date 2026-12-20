import type { ChangeCode, EvaluateCode, SchemaCode } from "../generated/rule-codes.ts";
import { Rational } from "../num/rational.ts";

export type Path = readonly (string | number)[];

export type Value = Rational | string | boolean | null | readonly Value[] | ValueMap;
export interface ValueMap {
  readonly [key: string]: Value;
}

export type Env = ValueMap;

export class EvalError extends Error {
  constructor(
    readonly code: EvaluateCode | SchemaCode | ChangeCode,
    readonly path: Path,
    message: string,
  ) {
    super(message);
    this.name = "EvalError";
  }
}

type Kind = "number" | "string" | "boolean" | "null" | "list" | "map";

export function kindOf(v: Value): Kind {
  if (v === null) return "null";
  if (v instanceof Rational) return "number";
  if (Array.isArray(v)) return "list";
  switch (typeof v) {
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    default:
      return "map";
  }
}

export function isMap(v: Value): v is ValueMap {
  return kindOf(v) === "map";
}

export function valuesEqual(a: Value, b: Value): boolean {
  if (a instanceof Rational || b instanceof Rational) {
    return a instanceof Rational && b instanceof Rational && a.equals(b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x: Value, i) => valuesEqual(x, b[i] as Value));
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const ma = a as ValueMap;
    const mb = b as ValueMap;
    const keys = Object.keys(ma);
    if (keys.length !== Object.keys(mb).length) return false;
    return keys.every((k) => Object.hasOwn(mb, k) && valuesEqual(ma[k] as Value, mb[k] as Value));
  }
  return a === b;
}

export function show(v: Value): string {
  if (v instanceof Rational) return v.toString();
  return JSON.stringify(v, (_k, x: unknown) => (x instanceof Rational ? x.toString() : x));
}
