import { readFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { dumpYaml } from "../../src/cli/yaml.ts";
import bundled from "../../src/core/generated/ruleset-jp-fair-display.json" with { type: "json" };
import { applyChanges, build, type BuildOutput, type Document, evaluate, type ReadFile, type Ruleset, validate } from "../../src/core/index.ts";
import { generateDocument, type GenKnobs } from "./gen-doc.ts";
import { ingestDocument } from "./ingest.ts";
import { Rng } from "./model.ts";
import { type Measurement, measurement, percentile } from "./report.ts";
import type { Scenario } from "./scenarios.ts";

export type UpdateScenario = Extract<Scenario, { kind: "ingest-docs" | "ingest-building" | "ruleset-bump" | "change-ripple" }>;

type UnitOutput = BuildOutput["units"][number];

const EXAMPLES = fileURLToPath(new URL("../../spec/examples/", import.meta.url));
const ENTRY = `${EXAMPLES}mansion.src.yaml`;
const UNITS_TOTAL = 65_000_000;
const WARMUP_DOCS = 20;
const PROFILE_TOP = 5;
const MIN_FLOOR_FOR_LISTING = 5;
const MIN_PER_FLOOR_FOR_LISTING = 3;

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const sorted = (xs: readonly number[]): number[] => [...xs].sort((a, b) => a - b);
const p50Of = (xs: readonly number[]): number => percentile(sorted(xs), 50);

function timed<T>(fn: () => T): [T, number] {
  const t0 = performance.now();
  const value = fn();
  return [value, performance.now() - t0];
}

function replaceOnce(text: string, pattern: RegExp, to: string): string {
  if (!pattern.test(text)) throw new Error(`mansion.src.yaml has no ${String(pattern)}`);
  return text.replace(pattern, to);
}

function sourceReader(patch: (text: string) => string): ReadFile {
  const cache = new Map<string, Uint8Array | undefined>();
  return (path) => {
    if (!cache.has(path)) {
      let bytes: Uint8Array | undefined;
      try {
        bytes = readFileSync(path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
      cache.set(path, bytes !== undefined && path === ENTRY ? encode(patch(decode(bytes))) : bytes);
    }
    return cache.get(path);
  };
}

// The listing of the example names unit u503, which exists only from five floors and three units per floor.
const keepListing = (top: number, perFloor: number) => (text: string) =>
  top >= MIN_FLOOR_FOR_LISTING && perFloor >= MIN_PER_FLOOR_FOR_LISTING ? text : replaceOnce(text, /ref: u503\b/, "ref: u201");

const asLdkKitchen = (top: number, perFloor: number) => (text: string) =>
  replaceOnce(keepListing(top, perFloor)(text), /\{id: kitchen, kind: k,/, "{id: kitchen, kind: ldk,");

function resolveMansion(readFile: ReadFile, top: number, perFloor: number): Document {
  const r = evaluate(ENTRY, { readFile, params: { top: String(top), per_floor: String(perFloor) } });
  if (!r.ok) throw new Error(`evaluate top=${top} per_floor=${perFloor}: ${r.error.code} ${r.error.message}`);
  return r.doc;
}

function buildOutput(doc: Document, options?: Parameters<typeof build>[1]): BuildOutput {
  const r = build(doc, options);
  if (!r.ok) throw new Error(`build: ${r.items.map((i) => `${i.code} ${i.message}`).join("; ")}`);
  return r.result;
}

function unitCount(doc: Document): number {
  return (doc.buildings as readonly { units: readonly unknown[] }[]).reduce((n, b) => n + b.units.length, 0);
}

const quantity = (n: number): string => n.toLocaleString("en-US");

function growth(prev: { readonly n: number; readonly p50: number }, n: number, p50: number): string {
  const exponent = Math.log(p50 / prev.p50) / Math.log(n / prev.n);
  return `growth vs n=${quantity(prev.n)}: time x${(p50 / prev.p50).toFixed(2)} for n x${(n / prev.n).toFixed(2)}, exponent ${exponent.toFixed(2)}`;
}

function duration(ms: number): string {
  const hours = ms / 3_600_000;
  return hours >= 48 ? `${(hours / 24).toFixed(1)} days` : `${hours.toFixed(1)} h`;
}

const SKIPPED_FRAMES = new Set(["(idle)", "(program)", "(root)"]);

async function profiled<T>(fn: () => T): Promise<{ value: T; profile: ProfileTop }> {
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    const value = fn();
    const { profile } = await session.post("Profiler.stop");
    const self = new Map<number, number>();
    profile.samples?.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas?.[i] ?? 0)));
    const byFunction = new Map<string, number>();
    let total = 0;
    for (const node of profile.nodes) {
      const { functionName, url, lineNumber } = node.callFrame;
      if (SKIPPED_FRAMES.has(functionName) || url.startsWith("node:inspector")) continue;
      const us = self.get(node.id) ?? 0;
      const name = `${functionName === "" ? "(anonymous)" : functionName} ${url === "" ? "native" : `${basename(url)}:${lineNumber + 1}`}`;
      byFunction.set(name, (byFunction.get(name) ?? 0) + us);
      total += us;
    }
    const top = [...byFunction].sort((a, b) => b[1] - a[1]).slice(0, PROFILE_TOP);
    return { value, profile: top.map(([name, us]) => `${name} ${((100 * us) / total).toFixed(1)}%`) };
  } finally {
    session.disconnect();
  }
}

type ProfileTop = readonly string[];

const profileNote = (top: number, lines: ProfileTop): string => `top ${PROFILE_TOP} self time at top=${top} (one unmeasured profiled run): ${lines.join("; ")}`;

function ingestDocs(s: Extract<UpdateScenario, { kind: "ingest-docs" }>): Measurement[] {
  const cores = availableParallelism();
  return s.spaces.map((spaces) => {
    const knobs: GenKnobs = { spaces, habitableShare: 0.5, extraDoorRate: 0.15, unknownRate: 0.3 };
    for (let warm = 1; warm <= WARMUP_DOCS; warm++) ingestDocument(generateDocument(knobs, new Rng(s.docs + warm)), 0);
    const timesMs: number[] = [];
    for (let seed = 1; seed <= s.docs; seed++) {
      const doc = generateDocument(knobs, new Rng(seed));
      const [records, ms] = timed(() => ingestDocument(doc, 0));
      if (records.length !== 1) throw new Error(`seed ${seed}: ${records.length} units`);
      timesMs.push(ms);
    }
    const p50 = p50Of(timesMs);
    const total = UNITS_TOTAL * p50;
    return measurement({
      scenario: s.id,
      step: `ingest-document-${spaces}-spaces`,
      n: s.docs,
      timesMs,
      budgetExceeded: 0,
      mismatches: 0,
      notes: [
        `${quantity(UNITS_TOTAL)} units at p50 ${p50.toFixed(2)} ms per unit: ${duration(total)} on 1 core, ${duration(total / cores)} on ${cores} cores (linear scaling assumed, not measured)`,
      ],
    });
  });
}

const STEPS = ["evaluate", "validate", "build"] as const;
type Step = (typeof STEPS)[number];

async function ingestBuilding(s: Extract<UpdateScenario, { kind: "ingest-building" }>, opts: { runs: number }): Promise<Measurement[]> {
  const out: Measurement[] = [];
  const previous = new Map<Step, { n: number; p50: number }>();
  for (const [index, top] of s.tops.entries()) {
    const last = index === s.tops.length - 1;
    const runs = last ? Math.min(opts.runs, 3) : opts.runs;
    const readFile = sourceReader(keepListing(top, s.perFloor));
    const times: Record<Step, number[]> = { evaluate: [], validate: [], build: [] };
    let n = 0;
    for (let run = 0; run < runs; run++) {
      const [doc, tEvaluate] = timed(() => resolveMansion(readFile, top, s.perFloor));
      const [report, tValidate] = timed(() => validate(doc));
      const [result, tBuild] = timed(() => build(doc));
      const errors = report.items.filter((i) => i.severity === "error");
      if (errors.length > 0 || !result.ok) throw new Error(`top=${top}: the document does not conform`);
      n = result.result.units.length;
      times.evaluate.push(tEvaluate);
      times.validate.push(tValidate);
      times.build.push(tBuild);
    }
    const notes: Record<Step, string[]> = { evaluate: [], validate: [], build: ["includes a second validate, which build runs on its own"] };
    if (last) {
      const doc = resolveMansion(readFile, top, s.perFloor);
      const hot: Record<Step, ProfileTop> = {
        evaluate: [],
        validate: (await profiled(() => validate(doc))).profile,
        build: (await profiled(() => build(doc))).profile,
      };
      hot.evaluate = (await profiled(() => resolveMansion(readFile, top, s.perFloor))).profile;
      for (const step of STEPS) notes[step].push(profileNote(top, hot[step]));
    }
    for (const step of STEPS) {
      const p50 = p50Of(times[step]);
      const prev = previous.get(step);
      if (prev !== undefined) notes[step].push(growth(prev, n, p50));
      previous.set(step, { n, p50 });
      out.push(measurement({ scenario: s.id, step, n, timesMs: times[step], budgetExceeded: 0, mismatches: 0, notes: notes[step] }));
    }
  }
  return out;
}

interface LayoutRules {
  readonly tatamiMm2: bigint;
  readonly habitable: ReadonlySet<string>;
  readonly service: ReadonlySet<string>;
  readonly kitchen: ReadonlySet<string>;
  readonly dkMin: { readonly single: bigint; readonly multi: bigint };
  readonly ldkMin: { readonly single: bigint; readonly multi: bigint };
}

type RulesetJson = typeof bundled;

function layoutRules(r: RulesetJson): LayoutRules {
  const p = r.params;
  const pair = (t: { single: number; multi: number }) => ({ single: BigInt(t.single), multi: BigInt(t.multi) });
  return {
    tatamiMm2: BigInt(p.tatami_mm2),
    habitable: new Set(p.habitable_kinds),
    service: new Set(p.service_kinds),
    kitchen: new Set(p.kitchen_kinds),
    dkMin: pair(p.dk_min_jo_tenths),
    ldkMin: pair(p.ldk_min_jo_tenths),
  };
}

function layoutCode(spaces: UnitOutput["spaces"], r: LayoutRules): string | null {
  const habitable = spaces.filter((x) => r.habitable.has(x.kind)).length;
  const service = spaces.filter((x) => r.service.has(x.kind)).length;
  if (habitable === 0) return null;
  const kitchen = spaces.filter((x) => r.kitchen.has(x.kind));
  const letters = new Set(kitchen.flatMap((x) => [...x.kind.toUpperCase()]));
  let shown = "R";
  if (letters.has("K")) {
    const declared = letters.has("L") ? "LDK" : letters.has("D") ? "DK" : "K";
    const jo = kitchen.reduce((sum, x) => sum + BigInt(x.area_mm2), 0n) * 10n / r.tatamiMm2;
    const key = habitable <= 1 ? "single" : "multi";
    shown = declared === "LDK" && jo >= r.ldkMin[key] ? "LDK" : declared !== "K" && jo >= r.dkMin[key] ? "DK" : "K";
  }
  return `${habitable}${shown}${service === 0 ? "" : service === 1 ? "+S" : `+${service}S`}`;
}

const BUMPED_JSON: RulesetJson = {
  ...bundled,
  version: "1.2",
  params: { ...bundled.params, dk_min_jo_tenths: { single: 40, multi: 60 }, ldk_min_jo_tenths: { single: 30, multi: 100 } },
};
const BUMPED: Ruleset = BUMPED_JSON;

function rulesetBump(s: Extract<UpdateScenario, { kind: "ruleset-bump" }>, opts: { runs: number }): Measurement[] {
  const rules = layoutRules(BUMPED_JSON);
  const out: Measurement[] = [];
  for (const top of s.tops) {
    const doc = resolveMansion(sourceReader(asLdkKitchen(top, s.perFloor)), top, s.perFloor);
    const before = buildOutput(doc).units;
    const full: number[] = [];
    const cheap: number[] = [];
    let fullCodes: (string | null)[] = [];
    let cheapCodes: (string | null)[] = [];
    for (let run = 0; run < opts.runs; run++) {
      const [bumped, tFull] = timed(() => buildOutput(doc, { ruleset: BUMPED }));
      const [codes, tCheap] = timed(() => before.map((u) => layoutCode(u.spaces, rules)));
      if (bumped.build.ruleset.version !== "1.2") throw new Error(`the bumped build records ruleset ${bumped.build.ruleset.version}`);
      fullCodes = bumped.units.map((u) => u.layout.code);
      cheapCodes = codes;
      full.push(tFull);
      cheap.push(tCheap);
    }
    const n = before.length;
    const changed = before.filter((u, i) => u.layout.code !== fullCodes[i]).length;
    const disagree = fullCodes.filter((c, i) => c !== cheapCodes[i]).length;
    if (changed === 0) throw new Error(`top=${top}: the bumped ruleset changed no layout code`);
    if (disagree > 0) throw new Error(`top=${top}: the layout-only path differs from the full build on ${disagree} of ${n} units`);
    const perUnitUs = (xs: readonly number[]) => ((1000 * p50Of(xs)) / n).toFixed(2);
    const sample = `${before[0]!.layout.code} -> ${fullCodes[0]}`;
    const base = { scenario: s.id, n, count: changed, budgetExceeded: 0, mismatches: 0 };
    out.push(
      measurement({ ...base, step: "full-build", timesMs: full, notes: [`${perUnitUs(full)} us per unit at p50`, `${changed} of ${n} layout codes changed, e.g. ${sample}`] }),
      measurement({
        ...base,
        step: "layout-only",
        timesMs: cheap,
        notes: [`${perUnitUs(cheap)} us per unit at p50`, `${(p50Of(full) / p50Of(cheap)).toFixed(0)}x faster than the full build, same codes on all ${n} units`],
      }),
    );
  }
  return out;
}

const BASE_PATH = "/doc/base.resolved.yaml";
const CHANGES_PATH = "/doc/ripple.changes.yaml";

function rippleChange(top: number, baseSha256: string): { floor: number; text: string } {
  const floor = Math.max(2, Math.ceil(top / 2));
  const text = [
    'madori_changes: "1.0"',
    `base: {path: base.resolved.yaml, sha256: ${baseSha256}}`,
    "changes:",
    `  - {op: set, target: bf${floor}/corridor, path: kind, value: terrace}`,
    "",
  ].join("\n");
  return { floor, text };
}

function changeRipple(s: Extract<UpdateScenario, { kind: "change-ripple" }>, opts: { runs: number }): Measurement[] {
  const out: Measurement[] = [];
  for (const top of s.tops) {
    const doc = resolveMansion(sourceReader(keepListing(top, s.perFloor)), top, s.perFloor);
    const base = encode(dumpYaml(doc, "numbers-up-to-4"));
    const { floor, text } = rippleChange(top, bytesToHex(sha256(base)));
    const files = new Map<string, Uint8Array>([
      [BASE_PATH, base],
      [CHANGES_PATH, encode(text)],
    ]);
    const readFile: ReadFile = (path) => files.get(path);
    const before = buildOutput(doc).units;
    const apply: number[] = [];
    const rebuild: number[] = [];
    let after: UnitOutput[] = [];
    for (let run = 0; run < opts.runs; run++) {
      const [applied, tApply] = timed(() => applyChanges(CHANGES_PATH, { readFile }));
      if (!applied.ok) throw new Error(`top=${top}: ${applied.error.code} ${applied.error.message}`);
      const [result, tRebuild] = timed(() => buildOutput(applied.doc));
      after = result.units;
      apply.push(tApply);
      rebuild.push(tRebuild);
    }
    const n = before.length;
    if (after.length !== n) throw new Error(`top=${top}: ${after.length} units after the change, ${n} before`);
    const ripple = after.filter((u, i) => !isDeepStrictEqual(u, before[i])).length;
    if (ripple === 0) throw new Error(`top=${top}: the change left every unit as it was`);
    const common = { scenario: s.id, n, count: ripple, budgetExceeded: 0, mismatches: 0 };
    const what = `bf${floor}/corridor kind common_corridor -> terrace`;
    out.push(
      measurement({
        ...common,
        step: "apply-changes",
        timesMs: apply,
        notes: [`${what}; ${ripple} of ${n} units differ after the change`, `base document ${(base.length / 1e6).toFixed(2)} MB; includes parsing the base and the CHG-04 validation of the whole result`],
      }),
      measurement({ ...common, step: "rebuild", timesMs: rebuild, notes: [`${ripple} of ${n} units differ after the change; the rebuild re-derives all ${n}`] }),
    );
  }
  return out;
}

export async function runUpdateScenario(s: UpdateScenario, opts: { runs: number }): Promise<Measurement[]> {
  switch (s.kind) {
    case "ingest-docs":
      return ingestDocs(s);
    case "ingest-building":
      return ingestBuilding(s, opts);
    case "ruleset-bump":
      return rulesetBump(s, opts);
    case "change-ripple":
      return changeRipple(s, opts);
  }
}
