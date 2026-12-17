import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import {
  type Adapter,
  compareResult,
  type Divergence,
  type Fixture,
  KINDS,
  type Kind,
  loadFixtures,
  parseDivergences,
} from "./lib/fixtures.ts";

type Status = "passed" | "floatLastUnit" | "failed" | "threw" | "unimplemented";

interface KindCounts {
  checked: number;
  passed: number;
  failed: number;
  unimplemented: number;
  floatLastUnit: number;
  diverged: number;
  stale: number;
  incomplete: number;
}

interface Problem {
  case: string;
  reason: string;
}

const MAX_FAILURES = 50;

function emptyCounts(): KindCounts {
  return { checked: 0, passed: 0, failed: 0, unimplemented: 0, floatLastUnit: 0, diverged: 0, stale: 0, incomplete: 0 };
}

function kindOf(caseId: string | undefined): string {
  return caseId?.split("/")[0] ?? "";
}

async function loadAdapters(dir: string, kinds: Set<Kind>): Promise<Map<Kind, Adapter>> {
  const out = new Map<Kind, Adapter>();
  for (const kind of kinds) {
    const file = resolve(dir, `${kind}.ts`);
    if (!existsSync(file)) continue;
    const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    if (typeof mod.default !== "function") throw new Error(`${file} has no default export function`);
    out.set(kind, mod.default as Adapter);
  }
  return out;
}

async function run(fixture: Fixture, adapter: Adapter | undefined): Promise<{ status: Status; reason?: string }> {
  if (adapter === undefined) return { status: "unimplemented", reason: `no adapter for ${fixture.kind}` };
  let raw: unknown;
  try {
    raw = await adapter(fixture.input);
  } catch (err) {
    return { status: "threw", reason: `adapter threw: ${err instanceof Error ? err.message : String(err)}` };
  }
  const verdict = compareResult(fixture, raw);
  if (!verdict.match) return { status: "failed", reason: verdict.reason };
  return { status: verdict.floatLastUnit ? "floatLastUnit" : "passed" };
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      json: { type: "boolean", default: false },
      require: { type: "string" },
      fixtures: { type: "string", default: "conformance/fixtures" },
      adapters: { type: "string", default: "scripts/adapters" },
      divergences: { type: "string", default: "conformance/divergences.yaml" },
    },
  });

  const fixtures = loadFixtures(values.fixtures);
  const divergences = existsSync(values.divergences) ? parseDivergences(readFileSync(values.divergences, "utf8")) : [];
  const present = new Set(fixtures.map((f) => f.kind));
  const adapters = await loadAdapters(values.adapters, present);

  let required: Set<string> | undefined;
  if (values.require !== undefined) {
    const names = values.require.split(",").map((s) => s.trim()).filter((s) => s !== "");
    required = names.includes("all") ? new Set(KINDS) : new Set(names);
    const unknown = [...required].filter((k) => !(KINDS as readonly string[]).includes(k));
    if (unknown.length > 0) throw new Error(`--require: unknown kind ${unknown.join(", ")}`);
  }

  const byKind: Record<string, KindCounts> = {};
  const counts = (kind: string) => (byKind[kind] ??= emptyCounts());
  const failures: Problem[] = [];
  const staleList: Problem[] = [];
  const incompleteList: Problem[] = [];
  const otherIncomplete: Problem[] = [];

  const byCase = new Map<string, Divergence>();
  const ids = new Set(fixtures.map((f) => f.id));
  for (const d of divergences) {
    const label = d.case ?? "(no case)";
    const problems = [...d.problems];
    if (d.case !== undefined && byCase.has(d.case)) problems.push("duplicate entry");
    if (problems.length > 0) {
      const problem = { case: label, reason: `incomplete divergence: ${problems.join(", ")}` };
      if (KINDS.includes(kindOf(d.case) as Kind)) {
        counts(kindOf(d.case)).incomplete++;
        incompleteList.push(problem);
      } else {
        otherIncomplete.push(problem);
      }
    }
    if (d.case === undefined) continue;
    if (!ids.has(d.case)) {
      if (KINDS.includes(kindOf(d.case) as Kind)) counts(kindOf(d.case)).stale++;
      staleList.push({ case: d.case, reason: "stale divergence: no such fixture" });
    }
    byCase.set(d.case, d);
  }

  for (const fixture of fixtures) {
    const c = counts(fixture.kind);
    c.checked++;
    const { status, reason } = await run(fixture, adapters.get(fixture.kind));
    const divergence = byCase.get(fixture.id);
    if (divergence !== undefined && (status === "passed" || status === "floatLastUnit")) {
      c.stale++;
      staleList.push({ case: fixture.id, reason: "stale divergence: the case now matches the reference" });
    }
    if (divergence !== undefined && status === "failed") {
      c.diverged++;
      c.passed++;
      continue;
    }
    if (status === "passed") c.passed++;
    else if (status === "floatLastUnit") {
      c.passed++;
      c.floatLastUnit++;
    } else {
      c.failed++;
      if (status === "unimplemented") c.unimplemented++;
      failures.push({ case: fixture.id, reason: reason ?? status });
    }
  }

  const total = emptyCounts();
  for (const c of Object.values(byKind)) {
    for (const k of Object.keys(total) as (keyof KindCounts)[]) total[k] += c[k];
  }
  total.incomplete += otherIncomplete.length;

  const report = {
    checked: total.checked,
    passed: total.passed,
    failed: total.failed,
    unimplemented: total.unimplemented,
    divergences: divergences.length,
    diverged: total.diverged,
    floatLastUnit: total.floatLastUnit,
    stale: total.stale,
    incomplete: total.incomplete,
    byKind,
    failures: [...staleList, ...incompleteList, ...otherIncomplete, ...failures].slice(0, MAX_FAILURES),
  };

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const { byKind: _k, failures: list, ...summary } = report;
    console.log(Object.entries(summary).map(([k, v]) => `${k}=${String(v)}`).join(" "));
    for (const [kind, c] of Object.entries(byKind)) {
      console.log(`  ${kind}: ${Object.entries(c).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    }
    for (const p of list) console.log(`  ${p.case}: ${p.reason}`);
  }

  if (required === undefined) return 0;
  const blocking =
    otherIncomplete.length +
    [...required].reduce((n, kind) => {
      const c = byKind[kind] ?? emptyCounts();
      return n + c.failed + c.stale + c.incomplete;
    }, 0);
  return blocking > 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(2);
  },
);
