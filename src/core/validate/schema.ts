import { Ajv2020 } from "ajv/dist/2020.js";
import { type DataMap, put } from "../evaluate/data.ts";
import schemas from "../generated/schemas.json" with { type: "json" };
import { BEYOND_SPEC, LIMITS } from "../expr/limits.ts";
import { Rational } from "../num/rational.ts";
import { type Issue, issue } from "./issue.ts";

const MADORI_SCHEMA = "https://example.invalid/madori/1.0/madori.schema.json";

const ajv = new Ajv2020({ strict: false, allErrors: true });
for (const schema of Object.values(schemas)) ajv.addSchema(schema);

export function schemaIssues(doc: DataMap): Issue[] {
  const check = ajv.getSchema(MADORI_SCHEMA);
  if (check === undefined) throw new Error(`schema ${MADORI_SCHEMA} is not bundled`);
  const { json, problems } = jsonValue(doc);
  if (problems.length > 0) return problems.map(([at, what]) => issue("SCH-01", `${at === "" ? "/" : at}: ${what}`));
  if (check(json)) return [];
  return (check.errors ?? []).map((e) =>
    issue("SCH-01", `${e.instancePath === "" ? "/" : e.instancePath}: ${e.message ?? "does not match the schema"}`),
  );
}

const MAGNITUDE = BigInt(LIMITS.numberMagnitude);

function tooLarge(d: bigint | Rational): boolean {
  return typeof d === "bigint" ? d > MAGNITUDE || d < -MAGNITUDE : d.abs().compare(Rational.of(MAGNITUDE)) > 0;
}

// Ajv validates JSON numbers, so a non-integer is given to it as a double. The schemas ask of a number
// only whether it is an integer, whether it is a multiple of 0.5, and how it compares with small integer
// bounds (`test/api.test.ts` checks this). Where the nearest double would answer one of those unlike the
// exact value, as 400 does for 400.0000000000000001, the double is a stand-in that answers as the value:
// a quarter off the nearest half toward the value, or, past 2^50, where doubles soon hold no quarters,
// a fixed one beyond every bound.
function schemaDouble(r: Rational): number {
  const d = nearestDouble(r);
  if (Math.abs(d) >= 2 ** 50) return Math.sign(d) * (2 ** 50 + (r.den === 2n ? 0.5 : 0.25));
  if (!Number.isInteger(2 * d)) return d;
  const c = r.compare(Rational.of(BigInt(2 * d), 2n));
  return d + c * 0.25;
}

// `Number(num) / Number(den)` rounds three times and is NaN once both parts pass 2^1024. A quotient of
// at least 55 bits whose lowest bit marks a dropped remainder makes `Number` round once, as it would
// round the exact value. The exact core (src/core/num) holds no doubles, so this lives here.
export function nearestDouble(r: Rational): number {
  const a = r.num < 0n ? -r.num : r.num;
  if (a === 0n) return 0;
  const shift = 55 - (bitLength(a) - bitLength(r.den));
  const [n, d] = shift >= 0 ? [a << BigInt(shift), r.den] : [a, r.den << BigInt(-shift)];
  let q = n / d;
  if (q * d !== n) q |= 1n;
  const x = Number(q) * 2 ** -shift;
  return r.num < 0n ? -x : x;
}

function bitLength(a: bigint): number {
  const hex = a.toString(16);
  return hex.length * 4 - (Math.clz32(Number.parseInt(hex[0]!, 16)) - 28);
}

type Step =
  | { readonly enter: unknown; readonly at: string; readonly depth: number; readonly inExt: boolean; readonly set: (json: unknown) => void }
  | { readonly leave: object };

// The caller's document may be any JavaScript value, so the walk checks that it is `Data` and keeps its
// own stack. The later stages compute geometry in doubles, which are not exact past 2^53 and overflow
// when such numbers are multiplied, so those numbers are reported here; nothing reads the numbers in
// `ext` (SPEC 11). A document nested deeper than a YAML file may be is reported too, as it could not be
// written and read back (EVL-12).
function jsonValue(doc: unknown): { json: unknown; problems: [string, string][] } {
  const problems: [string, string][] = [];
  const ancestors = new Set<object>();
  let json: unknown;
  const steps: Step[] = [{ enter: doc, at: "", depth: 0, inExt: false, set: (j) => (json = j) }];
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if ("leave" in step) {
      ancestors.delete(step.leave);
      continue;
    }
    const { enter: d, at, depth, inExt, set } = step;
    if (d === null || typeof d === "boolean" || typeof d === "string") {
      set(d);
      continue;
    }
    if (typeof d === "bigint" || (d instanceof Rational && !d.isInteger())) {
      if (!inExt && tooLarge(d)) problems.push([at, `the number is beyond ±2^53 as a double (${BEYOND_SPEC})`]);
      set(typeof d === "bigint" ? Number(d) : schemaDouble(d));
      continue;
    }
    const proto = typeof d === "object" ? Object.getPrototypeOf(d) : undefined;
    const isList = Array.isArray(d);
    if (!isList && proto !== Object.prototype && proto !== null) {
      problems.push([at, `${describe(d)} is not a document value`]);
      continue;
    }
    const collection = d as object;
    if (depth + 1 > LIMITS.yamlDepth) {
      problems.push([at, `the document nests more than ${LIMITS.yamlDepth} deep (${BEYOND_SPEC})`]);
      continue;
    }
    if (ancestors.has(collection)) {
      problems.push([at, "the document contains itself"]);
      continue;
    }
    ancestors.add(collection);
    steps.push({ leave: collection });
    const children: [string, unknown][] = isList
      ? Array.from(d as unknown[], (v, i) => [String(i), v])
      : Object.entries(collection);
    const out: { [key: string]: unknown } | unknown[] = isList ? [] : {};
    set(out);
    for (let i = children.length - 1; i >= 0; i--) {
      const [k, v] = children[i]!;
      steps.push({
        enter: v,
        at: `${at}/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`,
        depth: depth + 1,
        inExt: inExt || (!isList && k === "ext"),
        set: isList ? (j) => ((out as unknown[])[i] = j) : (j) => put(out as { [key: string]: unknown }, k, j),
      });
    }
  }
  return { json, problems };
}

function describe(v: unknown): string {
  if (typeof v === "number") return `the JavaScript number ${v} (document numbers are bigint or Rational)`;
  if (v instanceof Rational) return `the Rational ${v} (an integer is a bigint)`;
  if (typeof v === "object") return `a ${Object.getPrototypeOf(v)?.constructor?.name ?? "object"}`;
  return v === undefined ? "undefined" : `a ${typeof v}`;
}
