import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import rules from "../src/core/generated/rules.json" with { type: "json" };
import { type Adapter, decode, KINDS, loadFixtures, type Value, type ValueObject } from "./lib/fixtures.ts";

function emitted(result: Value): string[] {
  if (result === null || typeof result !== "object" || Array.isArray(result)) return [];
  const r = result as ValueObject;
  if (r.error !== undefined) {
    const code = (r.error as ValueObject).code;
    return typeof code === "string" ? [code] : [];
  }
  const ok = r.ok as ValueObject | null;
  if (ok === null || typeof ok !== "object" || Array.isArray(ok)) return [];
  const items = Array.isArray(ok.items) ? (ok.items as Value[][]).map((i) => i[1]) : [];
  const issues = Array.isArray(ok.issues) ? (ok.issues as ValueObject[]).map((i) => i.code) : [];
  return [...items, ...issues].filter((c): c is string => typeof c === "string");
}

async function main(): Promise<number> {
  const counts = new Map<string, number>(rules.map((r) => [r.code, 0]));
  const adapters = new Map<string, Adapter>();
  for (const kind of KINDS) {
    const file = resolve("scripts/adapters", `${kind}.ts`);
    if (existsSync(file)) adapters.set(kind, (await import(pathToFileURL(file).href)).default as Adapter);
  }
  for (const fixture of loadFixtures("conformance/fixtures")) {
    const adapter = adapters.get(fixture.kind);
    if (adapter === undefined) continue;
    let result: Value;
    try {
      result = decode(await adapter(fixture.input));
    } catch {
      continue;
    }
    for (const code of new Set(emitted(result))) {
      if (counts.has(code)) counts.set(code, counts.get(code)! + 1);
    }
  }
  const never = [...counts].filter(([, n]) => n === 0).map(([code]) => code);
  console.log(`${counts.size - never.length} of ${counts.size} rule codes emitted on the fixtures`);
  if (never.length > 0) console.log(`never emitted: ${never.join(", ")}`);
  return never.length === 0 ? 0 : 1;
}

process.exit(await main());
