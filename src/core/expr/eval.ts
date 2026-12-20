import { decimalString } from "../num/decimal.ts";
import { Rational } from "../num/rational.ts";
import { BEYOND_SPEC, LIMITS } from "./limits.ts";
import { type Ast, type BinaryOp, type CompareOp, parseExpr } from "./parser.ts";
import { type Env, EvalError, isMap, kindOf, type Path, show, type Value, valuesEqual } from "./value.ts";

function needNum(v: Value, path: Path, what: string): Rational {
  if (v === null) throw new EvalError("EVL-15", path, `${what} is unknown (null)`);
  if (!(v instanceof Rational)) throw new EvalError("EVL-03", path, `${what} must be a number, got ${show(v)}`);
  return v;
}

function needBool(v: Value, path: Path, what: string): boolean {
  if (v === null) throw new EvalError("EVL-15", path, `${what} is unknown (null)`);
  if (typeof v !== "boolean") throw new EvalError("EVL-03", path, `${what} must be a boolean, got ${show(v)}`);
  return v;
}

function lookup(parts: string[], env: Env, path: Path): Value {
  const undefinedName = () => new EvalError("EVL-02", path, `name "${parts.join(".")}" is not defined`);
  const [first, ...rest] = parts;
  if (!Object.hasOwn(env, first!)) throw undefinedName();
  let v = env[first!]!;
  for (const p of rest) {
    if (!isMap(v) || !Object.hasOwn(v, p)) throw undefinedName();
    v = v[p]!;
  }
  return v;
}

const NUMBER_BOUND = 1n << BigInt(LIMITS.numberBits);

function sized(r: Rational, path: Path): Rational {
  if (r.num >= NUMBER_BOUND || r.num <= -NUMBER_BOUND || r.den >= NUMBER_BOUND) {
    throw new EvalError("EVL-03", path, `a result needs more than ${LIMITS.numberBits} bits in its numerator or denominator (${BEYOND_SPEC})`);
  }
  return r;
}

function binary(op: BinaryOp, a: Rational, b: Rational, path: Path): Rational {
  switch (op) {
    case "+":
      return a.add(b);
    case "-":
      return a.sub(b);
    case "*":
      return a.mul(b);
  }
  if (b.isZero()) throw new EvalError("EVL-03", path, "division by zero");
  switch (op) {
    case "/":
      return a.div(b);
    case "//":
      return a.floorDiv(b);
    default:
      return a.mod(b);
  }
}

function compare(op: CompareOp, a: Value, b: Value, path: Path): boolean {
  if (a === null || b === null) throw new EvalError("EVL-15", path, "comparison operand is unknown (null)");
  if (kindOf(a) !== kindOf(b)) {
    throw new EvalError("EVL-03", path, `cannot compare values of different kinds (${show(a)} and ${show(b)})`);
  }
  if (op === "==") return valuesEqual(a, b);
  if (op === "!=") return !valuesEqual(a, b);
  if (!(a instanceof Rational)) throw new EvalError("EVL-03", path, `only numbers can be ordered, got ${show(a)}`);
  const c = a.compare(b as Rational);
  return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
}

const YEAR_MONTH_DAY = /^([0-9]{4})-([0-9]{2})(?:-([0-9]{2}))?$/;
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

function yearsSince(v: Value, env: Env, path: Path): Rational {
  if (!Object.hasOwn(env, "as_of")) {
    throw new EvalError("EVL-11", path, "years_since needs the parameter as_of (reference date YYYY-MM-DD)");
  }
  const asOf = env.as_of!;
  const m = typeof v === "string" ? YEAR_MONTH_DAY.exec(v) : null;
  const a = typeof asOf === "string" ? DATE.exec(asOf) : null;
  if (!m || !a) {
    throw new EvalError("EVL-03", path, `years_since needs a year-month or date string and as_of a date (${show(v)}, ${show(asOf)})`);
  }
  const [y, mo, d] = [BigInt(m[1]!), BigInt(m[2]!), BigInt(m[3] ?? "1")];
  const [ay, am, ad] = [BigInt(a[1]!), BigInt(a[2]!), BigInt(a[3]!)];
  const beforeAnniversary = am < mo || (am === mo && ad < d);
  return Rational.of(ay - y - (beforeAnniversary ? 1n : 0n));
}

const UNARY_FUNCTIONS: Record<string, (x: Rational) => Rational> = {
  abs: (x) => x.abs(),
  floor: (x) => x.floor(),
  ceil: (x) => x.ceil(),
  round_half_up: (x) => x.roundHalfUp(),
};

function arity(name: string, path: Path, expected: string): EvalError {
  return new EvalError("EVL-01", path, `${name} takes ${expected}`);
}

function call(name: string, args: Ast[], env: Env, path: Path): Value {
  if (name === "if") {
    if (args.length !== 3) throw arity("if", path, "3 arguments: if(condition, then, else)");
    const c = needBool(ev(args[0]!, env, path), path, "condition of if");
    return ev(c ? args[1]! : args[2]!, env, path);
  }
  const vals = args.map((a) => ev(a, env, path));
  if (name === "min" || name === "max") {
    if (vals.length === 0) throw arity(name, path, "at least 1 argument");
    const nums = vals.map((v) => needNum(v, path, `argument of ${name}`));
    const pick = name === "min" ? -1 : 1;
    return nums.reduce((best, x) => (x.compare(best) === pick ? x : best));
  }
  const unary = Object.hasOwn(UNARY_FUNCTIONS, name) ? UNARY_FUNCTIONS[name] : undefined;
  if (unary !== undefined) {
    if (vals.length !== 1) throw arity(name, path, "1 argument");
    return unary(needNum(vals[0]!, path, `argument of ${name}`));
  }
  if (name === "years_since") {
    if (vals.length !== 1) throw arity(name, path, "1 argument");
    return yearsSince(vals[0]!, env, path);
  }
  throw new EvalError("EVL-02", path, `function "${name}" is not defined`);
}

export function ev(ast: Ast, env: Env, path: Path): Value {
  switch (ast.k) {
    case "lit":
      return ast.value;
    case "name":
      return lookup(ast.parts, env, path);
    case "neg":
      return needNum(ev(ast.arg, env, path), path, "operand of unary -").neg();
    case "not":
      return !needBool(ev(ast.arg, env, path), path, "operand of not");
    case "and":
    case "or": {
      const a = needBool(ev(ast.left, env, path), path, `left side of ${ast.k}`);
      if (a === (ast.k === "or")) return a;
      return needBool(ev(ast.right, env, path), path, `right side of ${ast.k}`);
    }
    case "bin": {
      const a = needNum(ev(ast.left, env, path), path, `left side of ${ast.op}`);
      const b = needNum(ev(ast.right, env, path), path, `right side of ${ast.op}`);
      return sized(binary(ast.op, a, b, path), path);
    }
    case "cmp":
      return compare(ast.op, ev(ast.left, env, path), ev(ast.right, env, path), path);
    case "call":
      return call(ast.name, ast.args, env, path);
  }
}

export function evalExpr(src: string, env: Env, path: Path): Value {
  return ev(parseExpr(src, path), env, path);
}

type JsonScalar = boolean | string | bigint | Rational;

// SPEC 5.3: integers become bigint; other finite decimals stay Rational (write them with decimalString).
export function toJson(v: Value, path: Path): JsonScalar {
  if (typeof v === "boolean" || typeof v === "string") return v;
  if (v instanceof Rational) {
    if (v.isInteger()) return v.num;
    if (decimalString(v) === undefined) {
      throw new EvalError("EVL-03", path, `result ${v} is not a finite decimal (round it with floor or similar)`);
    }
    return v;
  }
  throw new EvalError("EVL-03", path, `expression result ${show(v)} cannot be used as a value`);
}
