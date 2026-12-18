// Prints {"<file>": <value>, ...} for the given YAML files as a YAML 1.2 reader sees them, for
// scripts/pyyaml-compare.py. Integers are written as exact digits and floats always with a "." or an
// exponent, so Python's json module gives int and float as the YAML 1.2 reader typed them.
// Usage: npx tsx scripts/yaml12-to-json.ts <file.yaml> ...

import { readFileSync } from "node:fs";
import { parse } from "yaml";

function toJson(v: unknown): string {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`${v} has no JSON form`);
    const text = JSON.stringify(v);
    return /[.e]/.test(text) ? text : `${text}.0`;
  }
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(toJson).join(",")}]`;
  if (typeof v === "object") {
    return `{${Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${JSON.stringify(k)}:${toJson(x)}`)
      .join(",")}}`;
  }
  throw new Error(`${String(v)} has no JSON form`);
}

const files = process.argv.slice(2);
const entries = files.map((f) => `${JSON.stringify(f)}:${toJson(parse(readFileSync(f, "utf8"), { version: "1.2", intAsBigInt: true }))}`);
process.stdout.write(`{${entries.join(",")}}\n`);
