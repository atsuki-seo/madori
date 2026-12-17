import { evalExpr } from "../../src/core/expr/eval.ts";
import { EvalError, type Value as EvalValue } from "../../src/core/expr/value.ts";
import { Rational } from "../../src/core/num/rational.ts";
import { DateValue, Num, type Value } from "../lib/fixtures.ts";

export function toEvalValue(v: Value): EvalValue {
  if (v instanceof Num) return Rational.of(v.num, v.den);
  if (v instanceof DateValue) throw new Error(`a ${v.type} is not an evaluator value`);
  if (Array.isArray(v)) return v.map(toEvalValue);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toEvalValue(x)]));
  }
  return v;
}

export function fromEvalValue(v: EvalValue): Value {
  if (v instanceof Rational) return new Num(v.num, v.den);
  if (Array.isArray(v)) return v.map(fromEvalValue);
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromEvalValue(x)]));
  }
  return v as Value;
}

export function inputFields(input: Value): Record<string, Value> {
  if (input === null || typeof input !== "object" || Array.isArray(input) || input instanceof Num) {
    throw new Error("input is not an object");
  }
  return input as Record<string, Value>;
}

export function evalPath(v: Value | undefined): (string | number)[] {
  if (!Array.isArray(v)) throw new Error("path is not an array");
  return v.map((p) => (p instanceof Num ? Number(p.num) : (p as string)));
}

export function catchEval(run: () => unknown): unknown {
  try {
    return { ok: run() };
  } catch (err) {
    if (!(err instanceof EvalError)) throw err;
    return { error: { kind: "eval", code: err.code, path: [...err.path], message: err.message } };
  }
}

export default (input: Value): unknown => {
  const { src, env, path } = inputFields(input);
  if (typeof src !== "string") throw new Error("src is not a string");
  const evalEnv = toEvalValue(env ?? {});
  return catchEval(() => fromEvalValue(evalExpr(src, evalEnv as Record<string, EvalValue>, evalPath(path))));
};
