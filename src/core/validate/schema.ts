import { Ajv2020 } from "ajv/dist/2020.js";
import { type Data, type DataMap, put } from "../evaluate/data.ts";
import schemas from "../generated/schemas.json" with { type: "json" };
import { Rational } from "../num/rational.ts";
import type { Issue } from "./issue.ts";

const MADORI_SCHEMA = "https://example.invalid/madori/1.0/madori.schema.json";

const ajv = new Ajv2020({ strict: false, allErrors: true });
for (const schema of Object.values(schemas)) ajv.addSchema(schema);

export function schemaIssues(doc: DataMap): Issue[] {
  const check = ajv.getSchema(MADORI_SCHEMA);
  if (check === undefined) throw new Error(`schema ${MADORI_SCHEMA} is not bundled`);
  if (check(jsonValue(doc))) return [];
  return (check.errors ?? []).map((e) => ({
    severity: "error",
    code: "SCH-01",
    message: `${e.instancePath === "" ? "/" : e.instancePath}: ${e.message ?? "does not match the schema"}`,
  }));
}

// Ajv validates JSON numbers, so exact numbers become doubles here. The schemas test only types and
// small bounds, which doubles decide the same way.
function jsonValue(d: Data): unknown {
  if (typeof d === "bigint") return Number(d);
  if (d instanceof Rational) return Number(d.num) / Number(d.den);
  if (Array.isArray(d)) return d.map(jsonValue);
  if (d !== null && typeof d === "object") {
    const out: { [key: string]: unknown } = {};
    for (const [k, v] of Object.entries(d)) put(out, k, jsonValue(v as Data));
    return out;
  }
  return d;
}
