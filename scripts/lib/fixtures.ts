// Adapter contract (also in conformance/FORMAT.md, "Adapters").
//
// `scripts/adapters/<kind>.ts` default-exports `(input: Value) => unknown` (it may return a Promise).
// `input` is the fixture's `input` after `decode`: numbers are `Num`, dates are `DateValue`.
// The adapter calls the TypeScript implementation and returns the fixture's `expect` shape:
// `{ok: <value>}` or `{error: {kind: "eval", code, path, message?}}` or `{error: {kind: "rejected"}}`.
// Values use the fixture encoding (`{"$frac": "n/d"}`, `{"$int": "..."}`, `{"$date": "..."}`), and
// numbers may also be a JS `number`, a `bigint`, or a `Num`. The runner passes the result through
// `decode`, so both sides are compared as normalized values and numbers compare by rational value.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

export class Num {
  readonly num: bigint;
  readonly den: bigint;
  constructor(num: bigint, den: bigint) {
    if (den === 0n) throw new Error("zero denominator");
    const sign = den < 0n ? -1n : 1n;
    const g = gcd(num < 0n ? -num : num, den < 0n ? -den : den) || 1n;
    this.num = (sign * num) / g;
    this.den = (sign * den) / g;
  }
}

export class DateValue {
  constructor(
    readonly type: "date" | "datetime",
    readonly iso: string,
  ) {}
}

export type Value = null | boolean | string | Num | DateValue | Value[] | { [key: string]: Value };
export type ValueObject = { [key: string]: Value };
export type Path = (string | number)[];

export const KINDS = [
  "expr",
  "render",
  "to_json",
  "rename",
  "transform",
  "evaluate",
  "changes",
  "validate",
  "build",
  "geom_offset",
  "geom_edge_points",
  "geom_area",
  "geom_overlap",
] as const;
export type Kind = (typeof KINDS)[number];

export type Expect = { ok: Value } | { error: ValueObject };

export interface CorrectlyRounded {
  path: Path;
  value: Value;
}

export interface Fixture {
  id: string;
  kind: Kind;
  input: Value;
  expect: Expect;
  nearSites: number;
  correctlyRounded: CorrectlyRounded[];
}

export type Adapter = (input: Value) => unknown;

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

export function numFromDecimal(text: string): Num {
  const m = DECIMAL.exec(text);
  if (!m) throw new Error(`not a decimal number: ${text}`);
  const [, sign = "", int = "", frac = "", exp = "0"] = m;
  const shift = Number(exp) - frac.length;
  const digits = BigInt(sign + int + frac);
  return shift >= 0 ? new Num(digits * 10n ** BigInt(shift), 1n) : new Num(digits, 10n ** BigInt(-shift));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}

function decodeTagged(tag: string, body: unknown): Value {
  if (typeof body !== "string") throw new Error(`${tag} needs a string, got ${typeof body}`);
  switch (tag) {
    case "$int":
      return new Num(BigInt(body), 1n);
    case "$frac": {
      const m = /^(-?\d+)\/(\d+)$/.exec(body);
      if (!m) throw new Error(`bad $frac: ${body}`);
      return new Num(BigInt(m[1]!), BigInt(m[2]!));
    }
    case "$date":
      return new DateValue("date", body);
    case "$datetime":
      return new DateValue("datetime", body);
    default:
      throw new Error(`unknown tag ${tag}`);
  }
}

export function decode(raw: unknown): Value {
  if (raw === null || typeof raw === "boolean" || typeof raw === "string") return raw;
  if (raw instanceof Num || raw instanceof DateValue) return raw;
  if (typeof raw === "bigint") return new Num(raw, 1n);
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new Error(`non-finite number ${raw}`);
    return numFromDecimal(String(raw));
  }
  if (Array.isArray(raw)) return raw.map(decode);
  if (isPlainObject(raw)) {
    const keys = Object.keys(raw);
    const tag = keys.find((k) => k.startsWith("$"));
    if (tag !== undefined) {
      if (keys.length !== 1) throw new Error(`tagged object ${tag} has extra keys`);
      return decodeTagged(tag, raw[tag]);
    }
    const out: ValueObject = {};
    for (const k of keys) out[k] = decode(raw[k]);
    return out;
  }
  throw new Error(`cannot decode ${Object.prototype.toString.call(raw)}`);
}

type SourceReviver = (key: string, value: unknown, context: { source?: string }) => unknown;

// JSON.parse rounds integers above 2^53. The reviver's `source` (Node >= 21) keeps the exact text,
// so a bare number is read exactly even if a fixture did not use `$int`.
export function parseFixtureJson(text: string): Value {
  const parse = JSON.parse as (text: string, reviver: SourceReviver) => unknown;
  return decode(
    parse(text, (_key, value, context) =>
      typeof value === "number" && context.source !== undefined ? numFromDecimal(context.source) : value,
    ),
  );
}

function asObject(v: Value | undefined, what: string): ValueObject {
  if (!isPlainObject(v)) throw new Error(`${what} is not an object`);
  return v as ValueObject;
}

export function toExpect(v: Value | undefined, what = "expect"): Expect {
  const o = asObject(v, what);
  const keys = Object.keys(o);
  if (keys.length === 1 && keys[0] === "ok") return { ok: o.ok! };
  if (keys.length === 1 && keys[0] === "error") return { error: asObject(o.error, `${what}.error`) };
  throw new Error(`${what} must have exactly one of ok, error; got ${JSON.stringify(keys)}`);
}

export function parseFixture(id: string, text: string): Fixture {
  const f = asObject(parseFixtureJson(text), id);
  const kind = f.kind;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) {
    throw new Error(`${id}: unknown kind ${String(kind)}`);
  }
  if (!id.startsWith(`${kind}/`)) throw new Error(`${id}: kind ${kind} does not match its directory`);
  const check = f.float_check === undefined ? undefined : asObject(f.float_check, `${id} float_check`);
  const near = check?.near;
  return {
    id,
    kind: kind as Kind,
    input: f.input ?? null,
    expect: toExpect(f.expect, `${id} expect`),
    nearSites: Array.isArray(near) ? near.length : 0,
    correctlyRounded: parseCorrectlyRounded(check?.correctly_rounded, `${id} float_check.correctly_rounded`),
  };
}

function parseCorrectlyRounded(v: Value | undefined, what: string): CorrectlyRounded[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`${what} is not an array`);
  return v.map((entry, i) => {
    const o = asObject(entry, `${what}[${i}]`);
    if (!Array.isArray(o.path) || !Object.hasOwn(o, "value")) throw new Error(`${what}[${i}] needs path and value`);
    const path = o.path.map((seg): string | number => {
      if (typeof seg === "string") return seg;
      if (seg instanceof Num && seg.den === 1n) return Number(seg.num);
      throw new Error(`${what}[${i}] has a bad path segment ${show(seg)}`);
    });
    return { path, value: o.value! };
  });
}

export function loadFixtures(dir: string): Fixture[] {
  const out: Fixture[] = [];
  for (const kind of readdirSync(dir).sort()) {
    for (const file of readdirSync(join(dir, kind)).sort()) {
      if (!file.endsWith(".json")) continue;
      const id = `${kind}/${file}`;
      out.push(parseFixture(id, readFileSync(join(dir, id), "utf8")));
    }
  }
  return out;
}

export interface Difference {
  path: Path;
  scalar: boolean;
  detail: string;
}

function show(v: Value | undefined): string {
  if (v === undefined) return "(missing)";
  if (v instanceof Num) return v.den === 1n ? `${v.num}` : `${v.num}/${v.den}`;
  if (v instanceof DateValue) return `${v.type}:${v.iso}`;
  const s = JSON.stringify(v, (_k, x: unknown) =>
    x instanceof Num ? show(x) : typeof x === "bigint" ? String(x) : x,
  );
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

export function differences(expected: Value, actual: Value, path: Path = [], out: Difference[] = []): Difference[] {
  const differ = (scalar: boolean) =>
    out.push({ path, scalar, detail: `expected ${show(expected)}, got ${show(actual)}` });
  if (expected instanceof Num || actual instanceof Num) {
    if (!(expected instanceof Num && actual instanceof Num)) differ(false);
    else if (expected.num !== actual.num || expected.den !== actual.den) differ(true);
  } else if (expected instanceof DateValue || actual instanceof DateValue) {
    if (!(expected instanceof DateValue && actual instanceof DateValue)) differ(false);
    else if (expected.type !== actual.type || expected.iso !== actual.iso) differ(false);
  } else if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!(Array.isArray(expected) && Array.isArray(actual)) || expected.length !== actual.length) differ(false);
    else expected.forEach((e, i) => differences(e, actual[i]!, [...path, i], out));
  } else if (isPlainObject(expected) || isPlainObject(actual)) {
    if (!(isPlainObject(expected) && isPlainObject(actual))) differ(false);
    else {
      const e = expected as ValueObject;
      const a = actual as ValueObject;
      for (const k of Object.keys(e)) {
        if (Object.hasOwn(a, k)) differences(e[k]!, a[k]!, [...path, k], out);
        else out.push({ path: [...path, k], scalar: false, detail: "missing" });
      }
      for (const k of Object.keys(a)) {
        if (!Object.hasOwn(e, k)) out.push({ path: [...path, k], scalar: false, detail: `unexpected ${show(a[k])}` });
      }
    }
  } else if (expected !== actual) {
    differ(typeof expected === "string" && typeof actual === "string");
  }
  return out;
}

export function valuesEqual(a: Value, b: Value): boolean {
  return differences(a, b).length === 0;
}

function valueAt(v: Value, path: Path): Value | undefined {
  let cur: Value | undefined = v;
  for (const seg of path) {
    if (Array.isArray(cur) && typeof seg === "number") cur = cur[seg];
    else if (isPlainObject(cur) && typeof seg === "string" && Object.hasOwn(cur, seg)) cur = (cur as ValueObject)[seg];
    else return undefined;
  }
  return cur;
}

const isPrefix = (prefix: Path, path: Path) =>
  prefix.length <= path.length && prefix.every((seg, i) => seg === path[i]);

export function severityCodes(items: Value | undefined): Set<string> {
  if (!Array.isArray(items)) throw new Error("issue list is not an array");
  const out = new Set<string>();
  for (const item of items) {
    const [severity, code] = Array.isArray(item)
      ? [item[0], item[1]]
      : [asObject(item, "issue").severity, asObject(item, "issue").code];
    if (typeof severity !== "string" || typeof code !== "string") throw new Error(`bad issue ${show(item)}`);
    out.add(`${severity} ${code}`);
  }
  return out;
}

function setDifference(expected: Set<string>, actual: Set<string>): string | undefined {
  const missing = [...expected].filter((x) => !actual.has(x));
  const extra = [...actual].filter((x) => !expected.has(x));
  if (missing.length === 0 && extra.length === 0) return undefined;
  return `(severity, code) sets differ: missing [${missing.join(", ")}], extra [${extra.join(", ")}]`;
}

function without(v: Value, path: [string, string]): Value {
  const o = asObject(v, "output");
  const inner = o[path[0]];
  if (!isPlainObject(inner)) return o;
  const { [path[1]]: _dropped, ...rest } = inner as ValueObject;
  return { ...o, [path[0]]: rest };
}

export type Verdict = { match: true; floatLastUnit: boolean } | { match: false; reason: string };

function showPath(path: Path): string {
  return path.length === 0 ? "(root)" : path.join(".");
}

function compareError(expected: ValueObject, actual: Expect): Verdict {
  const kind = expected.kind;
  if (kind === "crash") {
    return {
      match: false,
      reason: `reference crashed (${show(expected.exception)}); only a divergences.yaml entry can accept this case`,
    };
  }
  if (!("error" in actual)) return { match: false, reason: `expected ${show(kind)} error, got ok` };
  const got = actual.error;
  if (got.kind !== kind) return { match: false, reason: `expected ${show(kind)} error, got ${show(got.kind)} error` };
  if (kind === "rejected") return { match: true, floatLastUnit: false };
  const diffs = differences({ code: expected.code ?? null, path: expected.path ?? null }, {
    code: got.code ?? null,
    path: got.path ?? null,
  });
  if (diffs.length === 0) return { match: true, floatLastUnit: false };
  return { match: false, reason: `error ${diffs.map((d) => `${showPath(d.path)}: ${d.detail}`).join("; ")}` };
}

export function compareExpect(fixture: Fixture, actual: Expect): Verdict {
  const expect = fixture.expect;
  if ("error" in expect) return compareError(expect.error, actual);
  if ("error" in actual) {
    return { match: false, reason: `expected ok, got error ${show(actual.error.code ?? actual.error.kind)}` };
  }
  let e = expect.ok;
  let a = actual.ok;
  switch (fixture.kind) {
    case "validate": {
      const diff = setDifference(severityCodes(asObject(e, "ok").items), severityCodes(asObject(a, "ok").items));
      return diff === undefined ? { match: true, floatLastUnit: false } : { match: false, reason: diff };
    }
    case "build": {
      const diff = setDifference(severityCodes(asObject(e, "ok").issues), severityCodes(asObject(a, "ok").issues));
      if (diff !== undefined) return { match: false, reason: `issues: ${diff}` };
      const { issues: _e, ...eRest } = without(e, ["build", "generator"]) as ValueObject;
      const { issues: _a, ...aRest } = without(a, ["build", "generator"]) as ValueObject;
      e = eRest;
      a = aRest;
      break;
    }
    case "evaluate":
    case "changes":
      e = without(e, ["provenance", "evaluator"]);
      a = without(a, ["provenance", "evaluator"]);
      break;
    default:
      break;
  }
  const diffs = differences(e, a);
  if (diffs.length === 0) return { match: true, floatLastUnit: false };
  // `float_check.near` says a rounding site lies within the SPEC 3.6 tolerance of its boundary but not
  // where in the output it lands (a flipped area propagates into sums, m2 and jo), so a fixture with such
  // a site accepts any difference that changes only numbers or strings, never the shape. A difference
  // under a `float_check.correctly_rounded` location passes only when the result there equals the
  // reference algorithm run with correctly rounded trigonometry (plan D9).
  const atCorrectlyRounded = (d: Difference) =>
    fixture.correctlyRounded.some((cr) => {
      const got = valueAt(a, cr.path);
      return got !== undefined && isPrefix(cr.path, d.path) && valuesEqual(cr.value, got);
    });
  if (diffs.every((d) => (fixture.nearSites > 0 && d.scalar) || atCorrectlyRounded(d))) {
    return { match: true, floatLastUnit: true };
  }
  const first = diffs[0]!;
  const more = diffs.length > 1 ? ` (+${diffs.length - 1} more)` : "";
  return { match: false, reason: `${showPath(first.path)}: ${first.detail}${more}` };
}

export function compareResult(fixture: Fixture, raw: unknown): Verdict {
  try {
    return compareExpect(fixture, toExpect(decode(raw), "adapter result"));
  } catch (err) {
    return { match: false, reason: `malformed adapter result: ${(err as Error).message}` };
  }
}

export const DIVERGENCE_TYPES = ["spec-governs", "float-last-unit"] as const;
const REQUIRED_FIELDS = ["case", "type", "spec", "reference", "ts", "test"] as const;

export interface Divergence {
  case: string | undefined;
  type: string | undefined;
  problems: string[];
}

export function parseDivergences(text: string): Divergence[] {
  const doc: unknown = parseYaml(text);
  if (doc === null || doc === undefined) return [];
  if (!Array.isArray(doc)) throw new Error("divergences file must be a YAML list");
  return doc.map((entry: unknown, i): Divergence => {
    if (!isPlainObject(entry)) return { case: undefined, type: undefined, problems: [`entry ${i} is not a mapping`] };
    const field = (k: string) => (typeof entry[k] === "string" && entry[k] !== "" ? entry[k] : undefined);
    const type = field("type");
    const required = type === "float-last-unit" ? ["case"] : REQUIRED_FIELDS;
    const problems = required.filter((k) => field(k) === undefined).map((k) => `missing ${k}`);
    if (type !== undefined && !(DIVERGENCE_TYPES as readonly string[]).includes(type)) {
      problems.push(`type must be one of ${DIVERGENCE_TYPES.join(", ")}`);
    }
    return { case: field("case"), type, problems };
  });
}
