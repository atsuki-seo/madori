import { put } from "../data/index.ts";
import { ev } from "../expr/eval.ts";
import { type Ast, parseExpr } from "../expr/parser.ts";
import { type Env, EvalError, type Path, type Value, valuesEqual } from "../expr/value.ts";
import { type Source, sourceToValue } from "./load.ts";

export const NAME = /^[a-z_][a-z0-9_]*$/;
export const RESERVED_NAMES = new Set(["unit", "building"]);
const DATE_FUNCTIONS = new Set(["years_since"]);

// The parameters an expression depends on (SPEC 5.5): those it names, and as_of where it calls a date
// function, since the function reads as_of (5.3) without naming it.
export function namesIn(ast: Ast, acc: Set<string>): Set<string> {
  switch (ast.k) {
    case "name":
      acc.add(ast.parts[0]!);
      break;
    case "neg":
    case "not":
      namesIn(ast.arg, acc);
      break;
    case "and":
    case "or":
    case "bin":
    case "cmp":
      namesIn(ast.left, acc);
      namesIn(ast.right, acc);
      break;
    case "call":
      if (DATE_FUNCTIONS.has(ast.name)) acc.add("as_of");
      for (const a of ast.args) namesIn(a, acc);
      break;
    case "lit":
      break;
  }
  return acc;
}

interface ParamSpec {
  readonly value: Source;
  readonly choices: readonly Value[] | undefined;
  readonly ast: Ast | undefined;
}

const isExpression = (v: Source): v is string => typeof v === "string" && v.startsWith("=");

// SPEC 5.5. Every expression is parsed in written order before any is evaluated, and evaluation starts
// from the names in sorted order, so a document with several errors reports the reference's one (S91).
export function evalParams(params: Source | undefined, overrides: ReadonlyMap<string, Source>): Env {
  if (params !== undefined && params !== null && !(params instanceof Map)) {
    throw new EvalError("EVL-12", ["params"], "params is a table of names to values");
  }
  const written = params ?? new Map<unknown, Source>();
  for (const k of [...written.keys(), ...overrides.keys()]) {
    if (typeof k !== "string") throw new EvalError("EVL-12", ["params"], `parameter name ${String(k)} is not a string`);
    if (RESERVED_NAMES.has(k) || !NAME.test(k)) {
      throw new EvalError("EVL-12", ["params", k], `parameter name "${k}" is not allowed (unit and building are reserved)`);
    }
  }
  for (const k of overrides.keys()) {
    if (!written.has(k)) throw new EvalError("EVL-02", ["params", k], `parameter "${k}" is not in the document`);
  }

  const specs = new Map<string, ParamSpec>();
  for (const [key, raw] of written) {
    const k = key as string;
    let value = raw;
    let choices: readonly Value[] | undefined;
    if (raw instanceof Map) {
      if ([...raw.keys()].some((x) => x !== "choices" && x !== "value") || !raw.has("value")) {
        throw new EvalError("EVL-12", ["params", k], "a parameter with choices is written {choices: [...], value: ...}");
      }
      const c = raw.get("choices");
      if (c !== undefined && c !== null) {
        if (!Array.isArray(c)) throw new EvalError("EVL-12", ["params", k, "choices"], "choices is a list");
        choices = c.map((x, i) => sourceToValue(x, ["params", k, "choices", i]));
      }
      value = raw.get("value")!;
    }
    if (overrides.has(k)) value = overrides.get(k)!;
    specs.set(k, { value, choices, ast: isExpression(value) ? parseExpr(value.slice(1), ["params", k]) : undefined });
  }

  const deps = new Map<string, string[]>();
  for (const [k, s] of specs) {
    deps.set(k, s.ast === undefined ? [] : [...namesIn(s.ast, new Set())].filter((n) => specs.has(n)).sort());
  }

  const env: { [key: string]: Value } = {};
  inDependencyOrder([...specs.keys()].sort(), deps, ["params"], (k) => {
    const { value, choices, ast } = specs.get(k)!;
    const path = ["params", k];
    const val = ast !== undefined ? ev(ast, env, path) : sourceToValue(value, path);
    if (choices !== undefined && !choices.some((c) => valuesEqual(c, val))) {
      throw new EvalError("EVL-14", path, `value of "${k}" is not one of its choices`);
    }
    put(env, k, val);
  });
  return env;
}

// A depth-first walk with its own stack, so a long chain of references cannot overflow the call stack.
export function inDependencyOrder(
  roots: readonly string[],
  deps: ReadonlyMap<string, readonly string[]>,
  at: Path,
  evaluate: (k: string) => void,
): void {
  const done = new Set<string>();
  const visiting = new Set<string>();
  const stack: { k: string; next: number }[] = [];
  const enter = (k: string): void => {
    if (visiting.has(k)) {
      const cycle = [...stack.map((f) => f.k), k].join(" -> ");
      throw new EvalError("EVL-04", [...at, k], `parameters refer to each other in a cycle: ${cycle}`);
    }
    visiting.add(k);
    stack.push({ k, next: 0 });
  };
  for (const root of roots) {
    if (done.has(root)) continue;
    enter(root);
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const d = deps.get(top.k)![top.next++];
      if (d !== undefined) {
        if (!done.has(d)) enter(d);
        continue;
      }
      stack.pop();
      visiting.delete(top.k);
      evaluate(top.k);
      done.add(top.k);
    }
  }
}
