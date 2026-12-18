import type { Env } from "../../src/core/expr/value.ts";
import { render } from "../../src/core/evaluate/template.ts";
import type { Value } from "../lib/fixtures.ts";
import { catchEval, evalPath, inputFields, toEvalValue } from "./expr.ts";

export default (input: Value): unknown => {
  const { template, env, path } = inputFields(input);
  if (typeof template !== "string") throw new Error("template is not a string");
  return catchEval(() => render(template, toEvalValue(env ?? {}) as Env, evalPath(path)));
};
