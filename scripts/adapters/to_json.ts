import { toJson } from "../../src/core/expr/eval.ts";
import { Rational } from "../../src/core/num/rational.ts";
import { Num, type Value } from "../lib/fixtures.ts";
import { catchEval, evalPath, inputFields, toEvalValue } from "./expr.ts";

export default (input: Value): unknown => {
  const { value, path } = inputFields(input);
  return catchEval(() => {
    const out = toJson(toEvalValue(value ?? null), evalPath(path));
    return out instanceof Rational ? new Num(out.num, out.den) : out;
  });
};
