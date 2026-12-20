import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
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

// The generated list must hold exactly the codes of its source, so an emptied or partial rules.json
// cannot pass as "0 of 0".
function sameCodesAsSpec(): boolean {
  const spec = parse(readFileSync("spec/definitions/rules.yaml", "utf8")) as { code: string }[] | null;
  const want = new Set((spec ?? []).map((r) => r.code));
  const have = new Set(rules.map((r) => r.code));
  const missing = [...want].filter((c) => !have.has(c));
  const extra = [...have].filter((c) => !want.has(c));
  if (want.size === 0) console.log("spec/definitions/rules.yaml lists no codes");
  if (have.size === 0) console.log("src/core/generated/rules.json lists no codes");
  if (missing.length > 0) console.log(`missing from rules.json: ${missing.join(", ")}`);
  if (extra.length > 0) console.log(`not in rules.yaml: ${extra.join(", ")}`);
  return want.size > 0 && have.size > 0 && missing.length === 0 && extra.length === 0;
}

async function main(): Promise<number> {
  if (!sameCodesAsSpec()) return 1;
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
