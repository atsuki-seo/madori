import { Ajv2020 } from "ajv/dist/2020.js";
import { type Data, type DataMap, put } from "../evaluate/data.ts";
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
  const tooLarge: string[] = [];
  const json = jsonValue(doc, "", tooLarge);
  if (tooLarge.length > 0) {
    return tooLarge.map((at) =>
      issue("SCH-01", `${at}: the number is beyond ±2^53 as a double (${BEYOND_SPEC})`),
    );
  }
  if (check(json)) return [];
  return (check.errors ?? []).map((e) =>
    issue("SCH-01", `${e.instancePath === "" ? "/" : e.instancePath}: ${e.message ?? "does not match the schema"}`),
  );
}

// Ajv validates JSON numbers, so exact numbers become doubles here. The schemas test only types and
// small bounds, which doubles decide the same way. The later stages compute geometry in doubles too,
// which are not exact past 2^53 and overflow when such numbers are multiplied, so they are reported here.
// Nothing reads the numbers in `ext` (SPEC 11), so they are not reported.
function jsonValue(d: Data, at: string, tooLarge: string[] | undefined): unknown {
  if (typeof d === "bigint" || d instanceof Rational) {
    const x = typeof d === "bigint" ? Number(d) : Number(d.num) / Number(d.den);
    if (!(x <= LIMITS.numberMagnitude && x >= -LIMITS.numberMagnitude)) tooLarge?.push(at === "" ? "/" : at);
    return x;
  }
  if (Array.isArray(d)) return d.map((v: Data, i) => jsonValue(v, `${at}/${i}`, tooLarge));
  if (d !== null && typeof d === "object") {
    const out: { [key: string]: unknown } = {};
    for (const [k, v] of Object.entries(d)) {
      put(out, k, jsonValue(v as Data, `${at}/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`, k === "ext" ? undefined : tooLarge));
    }
    return out;
  }
  return d;
}
