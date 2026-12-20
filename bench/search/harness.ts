import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";
import { runQuery } from "./columnar.ts";
import { BudgetExceeded, type Corpus, type Query, type QueryResult, type UnitRecord } from "./model.ts";
import { runOracle } from "./oracle.ts";
import { measurement, type Measurement } from "./report.ts";
import { CALIBRATION_IDS, type Calibration, calibrate, type OracleMode, SCENARIOS, type Scenario, type SynthKnobs } from "./scenarios.ts";
import { buildCorpusParallel, synthesize, type BuiltCorpus, WORKER_EXEC_ARGV } from "./synth.ts";
import type { ConcurrencyDone, ConcurrencyTask } from "./harness-worker.ts";
import { runUpdateScenario } from "./updates.ts";

type QueryScenario = Extract<Scenario, { kind: "query" }>;
type ConcurrencyScenario = Extract<Scenario, { kind: "concurrency" }>;

export interface HarnessOptions {
  readonly ns?: readonly number[];
  readonly runs: number;
  readonly warmup: number;
  readonly oracle?: OracleMode;
  readonly threads: number;
  readonly outDir: string;
  readonly keep: boolean;
  readonly profile?: string;
  readonly log: (line: string) => void;
}

export interface HarnessResult {
  readonly outDir: string;
  readonly measurements: readonly Measurement[];
  readonly mismatches: number;
  readonly summaryPath: string;
  readonly jsonlPath: string;
}

interface Extra {
  readonly qps?: number;
  readonly profileTop?: readonly string[];
}

const SAMPLE_MAX = 1_000_000;
const CACHE_MAX = 1_000_000;
const ORACLE_BUDGET_FACTOR = 10;
const GROWTH_LIMIT = 1.2;
const MB = 1024 * 1024;

const sameResult = (a: QueryResult, b: QueryResult): string | null => {
  if (a.count !== b.count) return `count ${a.count} vs ${b.count}`;
  if (a.hitHash !== b.hitHash) return `hitHash ${a.hitHash} vs ${b.hitHash}`;
  if (a.ids.length !== b.ids.length) return `ids length ${a.ids.length} vs ${b.ids.length}`;
  for (let i = 0; i < a.ids.length; i++) if (a.ids[i] !== b.ids[i]) return `ids[${i}] ${a.ids[i]} vs ${b.ids[i]}`;
  return null;
};

function timed<T>(budgetMs: number, f: (deadline: number) => T): { ms: number; value: T | null } {
  const t0 = performance.now();
  try {
    const value = f(t0 + budgetMs);
    return { ms: performance.now() - t0, value };
  } catch (e) {
    if (e instanceof BudgetExceeded) return { ms: performance.now() - t0, value: null };
    throw e;
  }
}

function recordSource(k: SynthKnobs): () => Iterable<UnitRecord> {
  let cache: UnitRecord[] | null = null;
  return () => {
    if (k.n > CACHE_MAX) return synthesize(k);
    cache ??= [...synthesize(k)];
    return cache;
  };
}

function oracleCheck(
  sc: QueryScenario,
  n: number,
  queries: readonly Query[],
  records: () => Iterable<UnitRecord>,
  actual: (q: Query) => QueryResult | null,
  engine: string,
  opts: HarnessOptions,
  mismatchesOf: Map<string, number>,
  carry: boolean,
): Measurement[] {
  const out: Measurement[] = [];
  for (const q of queries) {
    const got = actual(q);
    const t = timed(sc.budgetMs * ORACLE_BUDGET_FACTOR, (deadline) => runOracle(records(), q, { deadline }));
    let mismatches = 0;
    const notes: string[] = [];
    if (got === null) notes.push("engine exceeded its budget; not compared");
    else if (t.value === null) notes.push("oracle exceeded its budget; not compared");
    else {
      const diff = sameResult(got, t.value);
      if (diff !== null) {
        mismatches = 1;
        opts.log(`MISMATCH ${sc.id} n=${n} ${q.id}: ${diff}`);
      }
    }
    mismatchesOf.set(q.id, (mismatchesOf.get(q.id) ?? 0) + mismatches);
    out.push(
      measurement({
        scenario: sc.id,
        step: q.id,
        n,
        engine,
        timesMs: [t.ms],
        ...(t.value === null ? {} : { count: t.value.count, hitHash: t.value.hitHash }),
        budgetExceeded: t.value === null ? 1 : 0,
        mismatches: carry ? mismatches : 0,
        notes: mismatches > 0 && !carry ? [...notes, "mismatch counted on the columnar row"] : notes,
      }),
    );
  }
  return out;
}

async function profileRun(corpus: Corpus, q: Query, budgetMs: number, file: string): Promise<string[]> {
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: 100 });
  await session.post("Profiler.start");
  timed(budgetMs, (deadline) => runQuery(corpus, q, { deadline }));
  const { profile } = await session.post("Profiler.stop");
  session.disconnect();
  fs.writeFileSync(file, JSON.stringify(profile));
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map<string, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  samples.forEach((id, i) => {
    const frame = byId.get(id)?.callFrame;
    if (frame === undefined) return;
    const key = `${frame.functionName || "(anonymous)"} ${path.basename(frame.url)}:${frame.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (deltas[i + 1] ?? 0));
  });
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  return [...self]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([key, us]) => `${(us / 1000).toFixed(1)} ms (${((100 * us) / (total || 1)).toFixed(1)}%) ${key}`);
}

function calibrationOf(sc: QueryScenario | ConcurrencyScenario, opts: HarnessOptions): Calibration {
  const cal = calibrate(synthesize({ ...sc.data, n: Math.max(sc.data.n, CALIBRATION_IDS) }, { first: 0, count: CALIBRATION_IDS }));
  opts.log(
    `[${sc.id}] calibration over ids 0..${CALIBRATION_IDS - 1}: rent p05/p50/p71 ${cal.rentYen(0.05)}/${cal.rentYen(0.5)}/${cal.rentYen(0.714)} yen, area p50/p90 ${cal.floorAreaMm2(0.5)}/${cal.floorAreaMm2(0.9)} mm2, layouts ${cal.layouts.slice(0, 6).join(" ")}`,
  );
  return cal;
}

async function runQueryScenario(sc: QueryScenario, opts: HarnessOptions, tmp: string, emit: (m: Measurement[], extra?: Extra) => void): Promise<void> {
  const cal = calibrationOf(sc, opts);
  const ns = opts.ns ?? sc.doubling;
  const mode = opts.oracle ?? sc.oracle;
  const largest = Math.max(...ns);
  for (const n of ns) {
    const k: SynthKnobs = { ...sc.data, n };
    const shapeFile = sc.shapeStore === "file" ? path.join(tmp, `${sc.id}-${n}.shapes`) : undefined;
    opts.log(`[${sc.id}] n=${n}: building`);
    const t0 = performance.now();
    const built = await buildCorpusParallel(k, { threads: opts.threads, shared: false, ...(shapeFile === undefined ? {} : { shapeFile }) });
    const buildMs = performance.now() - t0;
    const buildRate = Math.round(n / (buildMs / 1000));
    emit([
      measurement({
        scenario: sc.id,
        step: "build",
        n,
        engine: "columnar",
        threads: opts.threads,
        timesMs: [buildMs],
        budgetExceeded: 0,
        mismatches: 0,
        notes: [`bytes=${built.columnBytes + built.shapeBytes}`, `columnBytes=${built.columnBytes}`, `shapeBytes=${built.shapeBytes}`, `records/s=${buildRate}`],
      }),
    ]);
    opts.log(`[${sc.id}] n=${n}: built in ${(buildMs / 1000).toFixed(1)} s, ${buildRate} records/s, ${((built.columnBytes + built.shapeBytes) / MB).toFixed(0)} MB`);

    const queries = sc.queries(n, cal);
    const mismatchesOf = new Map<string, number>();
    const results = new Map<string, QueryResult | null>();
    const rows = new Map<string, Measurement>();
    for (const q of queries) {
      for (let i = 0; i < opts.warmup; i++) {
        if (timed(sc.budgetMs, (deadline) => runQuery(built.corpus, q, { deadline })).value === null) break;
      }
      const times: number[] = [];
      let overruns = 0;
      let nondeterministic = 0;
      let first: QueryResult | null = null;
      for (let i = 0; i < opts.runs; i++) {
        const t = timed(sc.budgetMs, (deadline) => runQuery(built.corpus, q, { deadline }));
        times.push(t.ms);
        if (t.value === null) overruns++;
        else if (first === null) first = t.value;
        else if (sameResult(first, t.value) !== null) nondeterministic++;
      }
      if (nondeterministic > 0) opts.log(`MISMATCH ${sc.id} n=${n} ${q.id}: ${nondeterministic} runs differ from the first`);
      mismatchesOf.set(q.id, nondeterministic);
      results.set(q.id, overruns === opts.runs ? null : first);
      rows.set(
        q.id,
        measurement({
          scenario: sc.id,
          step: q.id,
          n,
          engine: "columnar",
          timesMs: times,
          ...(first === null ? {} : { count: first.count, hitHash: first.hitHash }),
          budgetExceeded: overruns,
          mismatches: nondeterministic,
        }),
      );
      opts.log(`[${sc.id}] n=${n} ${q.id}: p50 ${rows.get(q.id)!.p50Ms.toFixed(2)} ms, count ${first?.count ?? "-"}${overruns > 0 ? `, ${overruns} budget overruns` : ""}`);
    }

    const oracleRows: Measurement[] = [];
    if (mode === "full") {
      opts.log(`[${sc.id}] n=${n}: oracle over all ${n} records`);
      oracleRows.push(...oracleCheck(sc, n, queries, recordSource(k), (q) => results.get(q.id) ?? null, "oracle", opts, mismatchesOf, false));
    } else if (mode === "sample") {
      const m = Math.min(n, SAMPLE_MAX);
      const sk: SynthKnobs = { ...k, n: m };
      const sampleQueries = sc.queries(m, cal);
      opts.log(`[${sc.id}] n=${n}: oracle over the first ${m} records`);
      let sample: BuiltCorpus | null = null;
      try {
        if (m !== n) {
          const sampleFile = shapeFile === undefined ? undefined : `${shapeFile}.sample`;
          sample = await buildCorpusParallel(sk, { threads: opts.threads, shared: false, ...(sampleFile === undefined ? {} : { shapeFile: sampleFile }) });
        }
        const corpus = sample?.corpus ?? built.corpus;
        const sampleMismatches = new Map<string, number>();
        oracleRows.push(
          ...oracleCheck(
            sc,
            m,
            sampleQueries,
            recordSource(sk),
            (q) => timed(sc.budgetMs, (deadline) => runQuery(corpus, q, { deadline })).value,
            "oracle-sample",
            opts,
            sampleMismatches,
            m !== n,
          ),
        );
        if (m === n) for (const [id, v] of sampleMismatches) mismatchesOf.set(id, (mismatchesOf.get(id) ?? 0) + v);
      } finally {
        sample?.close();
      }
    }
    const final = [...rows.values()].map((r) => ({ ...r, mismatches: mismatchesOf.get(r.step) ?? r.mismatches }));
    emit([...final, ...oracleRows]);

    if (opts.profile !== undefined && n === largest) {
      const q = queries.find((x) => x.id === opts.profile);
      if (q === undefined) opts.log(`--profile: no query ${opts.profile} in ${sc.id}`);
      else {
        const file = path.join(opts.outDir, `${sc.id}-${q.id}-n${n}.cpuprofile`);
        const top = await profileRun(built.corpus, q, sc.budgetMs, file);
        emit([], { profileTop: [`${q.id} at n=${n} (${path.basename(file)})`, ...top] });
      }
    }
    built.close();
  }
}

async function runConcurrencyScenario(sc: ConcurrencyScenario, opts: HarnessOptions, emit: (m: Measurement[], extra?: Extra) => void): Promise<void> {
  const cal = calibrationOf(sc, opts);
  const n = opts.ns?.[0] ?? sc.data.n;
  const k: SynthKnobs = { ...sc.data, n };
  opts.log(`[${sc.id}] n=${n}: building a shared corpus`);
  const built = await buildCorpusParallel(k, { threads: opts.threads, shared: true });
  const { shapes, ...fields } = built.corpus;
  const chunks = [...shapes.chunks()];
  const queries = sc.queries(n, cal);
  const expected = queries.map((q) => timed(sc.budgetMs, (deadline) => runQuery(built.corpus, q, { deadline })).value);
  for (const threads of sc.threads) {
    opts.log(`[${sc.id}] ${threads} threads for ${sc.durationMs} ms`);
    const workers: Worker[] = [];
    const done: Promise<ConcurrencyDone>[] = [];
    const ready: Promise<void>[] = [];
    for (let w = 0; w < threads; w++) {
      const task: ConcurrencyTask = {
        task: "queries",
        corpus: fields,
        shapeCount: shapes.count,
        chunks,
        queries,
        expected: expected.map((e) => (e === null ? null : { count: e.count, hitHash: e.hitHash })),
        budgetMs: sc.budgetMs,
        index: w,
      };
      const worker = new Worker(new URL("./harness-worker.ts", import.meta.url), { workerData: task, execArgv: WORKER_EXEC_ARGV });
      workers.push(worker);
      ready.push(
        new Promise((resolve, reject) => {
          worker.once("message", (m: { type: "ready" }) => (m.type === "ready" ? resolve() : reject(new Error("unexpected message"))));
          worker.once("error", reject);
        }),
      );
      done.push(
        new Promise((resolve, reject) => {
          worker.on("message", (m: ConcurrencyDone | { type: "ready" }) => {
            if (m.type === "done") resolve(m);
          });
          worker.on("error", reject);
        }),
      );
    }
    try {
      await Promise.all(ready);
      const endAt = Date.now() + sc.durationMs;
      for (const w of workers) w.postMessage({ type: "go", endAt });
      const results = await Promise.all(done);
      const latencies = results.flatMap((r) => [...r.latenciesMs]);
      const overruns = results.reduce((s, r) => s + r.overruns, 0);
      const mismatches = results.reduce((s, r) => s + r.mismatches, 0);
      const elapsed = Math.max(...results.map((r) => r.elapsedMs));
      const qps = latencies.length / (elapsed / 1000);
      if (mismatches > 0) opts.log(`MISMATCH ${sc.id} n=${n} threads=${threads}: ${mismatches} results differ from the single-thread result`);
      const m = measurement({
        scenario: sc.id,
        step: "concurrency",
        n,
        engine: "columnar",
        threads,
        timesMs: latencies,
        count: latencies.length,
        budgetExceeded: overruns,
        mismatches,
        notes: [`queries/s=${qps.toFixed(1)}`],
      });
      opts.log(`[${sc.id}] ${threads} threads: ${qps.toFixed(1)} queries/s, p50 ${m.p50Ms.toFixed(2)} ms, p99 ${m.p99Ms.toFixed(2)} ms`);
      emit([m], { qps });
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }
  built.close();
}

const fmt = (v: number | undefined): string => (v === undefined || Number.isNaN(v) ? "-" : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));

function environment(startLoad: number[], endLoad: number[]): string[] {
  const git = (...args: string[]): string => {
    try {
      return execFileSync("git", args, { encoding: "utf8", cwd: import.meta.dirname }).trim();
    } catch {
      return "unknown";
    }
  };
  const dirty = git("status", "--porcelain").length > 0;
  const cpus = os.cpus();
  const load = (l: number[]) => l.map((x) => x.toFixed(2)).join(" ");
  return [
    `- node: ${process.version}`,
    `- cpu: ${cpus[0]?.model ?? "unknown"}`,
    `- cores: ${os.availableParallelism()}`,
    `- ram: ${(os.totalmem() / 1024 ** 3).toFixed(1)} GiB total, ${(os.freemem() / 1024 ** 3).toFixed(1)} GiB free at the end`,
    `- load average at start (1/5/15 min): ${load(startLoad)}`,
    `- load average at end (1/5/15 min): ${load(endLoad)}`,
    `- peak RSS: ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MiB`,
    `- git commit: ${git("rev-parse", "--short", "HEAD")}${dirty ? " (uncommitted changes)" : ""}`,
  ];
}

interface Row {
  readonly m: Measurement;
  readonly growth: number | undefined;
  readonly target: string;
}

function rowsOf(all: readonly Measurement[], scenarios: readonly Scenario[]): Row[] {
  const rows: Row[] = [];
  const byStep = new Map<string, Measurement[]>();
  for (const m of all) {
    if (m.step === "concurrency") continue;
    const key = `${m.scenario}\0${m.step}\0${m.engine}`;
    byStep.set(key, [...(byStep.get(key) ?? []), m]);
  }
  for (const m of all) {
    const series = (byStep.get(`${m.scenario}\0${m.step}\0${m.engine}`) ?? []).slice().sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
    const i = series.indexOf(m);
    const prev = i > 0 ? series[i - 1] : undefined;
    const growth =
      prev !== undefined && m.n !== undefined && prev.n !== undefined && prev.p50Ms > 0 && m.p50Ms > 0
        ? Math.log(m.p50Ms / prev.p50Ms) / Math.log(m.n / prev.n)
        : undefined;
    const sc = scenarios.find((s) => s.id === m.scenario);
    let target = "";
    if (sc?.kind === "query" && m.engine === "columnar" && m.step !== "build" && series[series.length - 1] === m) {
      const t = sc.targets[m.step];
      if (t !== undefined) target = `${m.p99Ms <= t.p99Ms ? "PASS" : "FAIL"} (provisional, p99 <= ${t.p99Ms} ms)`;
    }
    rows.push({ m, growth, target });
  }
  return rows;
}

function summaryOf(
  all: readonly Measurement[],
  extras: readonly Extra[],
  scenarios: readonly Scenario[],
  startLoad: number[],
  endLoad: number[],
  command: string,
): string {
  const lines: string[] = ["# Search benchmark summary", "", `command: \`${command}\``, "", "## Environment", "", ...environment(startLoad, endLoad), ""];
  const rows = rowsOf(
    all.filter((m) => m.engine === "columnar"),
    scenarios,
  );
  lines.push("## Results", "", "| scenario | n | step | p50 ms | p99 ms | max ms | count | mismatches | budget overruns | growth exponent | target |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const { m, growth, target } of rows) {
    const step = m.step === "concurrency" ? `concurrency x${m.threads}` : m.step;
    const g = growth === undefined ? "-" : `${growth.toFixed(2)}${growth > GROWTH_LIMIT ? " FLAG" : ""}`;
    lines.push(`| ${m.scenario} | ${m.n ?? "-"} | ${step} | ${fmt(m.p50Ms)} | ${fmt(m.p99Ms)} | ${fmt(m.maxMs)} | ${m.count ?? "-"} | ${m.mismatches} | ${m.budgetExceeded} | ${g} | ${target || "-"} |`);
  }
  const builds = all.filter((m) => m.step === "build");
  if (builds.length > 0) {
    lines.push("", "## Build", "", "| scenario | n | seconds | records/s | column MiB | shape MiB |", "| --- | --- | --- | --- | --- | --- |");
    for (const m of builds) {
      const note = (key: string): number => Number(m.notes.find((x) => x.startsWith(`${key}=`))?.slice(key.length + 1) ?? Number.NaN);
      lines.push(`| ${m.scenario} | ${m.n} | ${(m.p50Ms / 1000).toFixed(1)} | ${note("records/s")} | ${(note("columnBytes") / MB).toFixed(0)} | ${(note("shapeBytes") / MB).toFixed(0)} |`);
    }
  }
  const conc = all.filter((m) => m.step === "concurrency");
  if (conc.length > 0) {
    lines.push("", "## Concurrency", "", "| scenario | n | threads | queries | queries/s | p50 ms | p99 ms | max ms | mismatches | budget overruns |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const m of conc) {
      const qps = m.notes.find((x) => x.startsWith("queries/s="))?.slice(10) ?? "-";
      lines.push(`| ${m.scenario} | ${m.n} | ${m.threads} | ${m.count} | ${qps} | ${fmt(m.p50Ms)} | ${fmt(m.p99Ms)} | ${fmt(m.maxMs)} | ${m.mismatches} | ${m.budgetExceeded} |`);
    }
  }
  const checks = all.filter((m) => m.engine !== "columnar");
  if (checks.length > 0) {
    lines.push("", "## Oracle checks", "");
    const ns = [...new Set(checks.map((m) => `${m.scenario} ${m.engine} n=${m.n}`))];
    for (const key of ns) {
      const group = checks.filter((m) => `${m.scenario} ${m.engine} n=${m.n}` === key);
      const skipped = group.filter((m) => m.notes.some((x) => x.includes("not compared")));
      const seconds = group.reduce((s, m) => s + m.p50Ms, 0) / 1000;
      lines.push(`- ${key}: ${group.length} queries, ${seconds.toFixed(1)} s of oracle time, ${skipped.length} not compared${skipped.length > 0 ? ` (${skipped.map((m) => m.step).join(", ")})` : ""}`);
    }
  }
  const profiles = extras.flatMap((e) => (e.profileTop === undefined ? [] : [e.profileTop]));
  for (const top of profiles) lines.push("", `## Profile: ${top[0]}`, "", ...top.slice(1).map((l, i) => `${i + 1}. ${l}`));
  lines.push("");
  return lines.join("\n");
}

export async function runScenario(sc: Scenario, opts: HarnessOptions): Promise<HarnessResult> {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const jsonlPath = path.join(opts.outDir, `${sc.id}.jsonl`);
  const summaryPath = path.join(opts.outDir, "summary.md");
  fs.writeFileSync(jsonlPath, "");
  const all: Measurement[] = [];
  const extras: Extra[] = [];
  const emit = (ms: Measurement[], extra?: Extra): void => {
    for (const m of ms) {
      all.push(m);
      fs.appendFileSync(jsonlPath, `${JSON.stringify(m)}\n`);
    }
    if (extra !== undefined) extras.push(extra);
  };
  const startLoad = os.loadavg();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madori-bench-"));
  try {
    if (sc.kind === "query") await runQueryScenario(sc, opts, tmp, emit);
    else if (sc.kind === "concurrency") await runConcurrencyScenario(sc, opts, emit);
    else emit(await runUpdateScenario(sc, { runs: opts.runs }));
  } finally {
    if (opts.keep) opts.log(`kept ${tmp}`);
    else fs.rmSync(tmp, { recursive: true, force: true });
    const command = `harness.ts --scenario ${sc.id}${opts.ns === undefined ? "" : ` --n ${opts.ns.join(",")}`} --runs ${opts.runs} --warmup ${opts.warmup}${opts.oracle === undefined ? "" : ` --oracle ${opts.oracle}`} --threads ${opts.threads}`;
    fs.writeFileSync(summaryPath, summaryOf(all, extras, SCENARIOS, startLoad, os.loadavg(), command));
  }
  return { outDir: opts.outDir, measurements: all, mismatches: all.reduce((s, m) => s + m.mismatches, 0), summaryPath, jsonlPath };
}

export async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      scenario: { type: "string" },
      n: { type: "string" },
      runs: { type: "string", default: "7" },
      warmup: { type: "string", default: "2" },
      oracle: { type: "string" },
      threads: { type: "string" },
      out: { type: "string" },
      keep: { type: "boolean", default: false },
      profile: { type: "string" },
      "budget-ms": { type: "string" },
    },
  });
  const sc = SCENARIOS.find((s) => s.id === values.scenario);
  if (sc === undefined) {
    console.error(`usage: harness.ts --scenario <${SCENARIOS.map((s) => s.id).join("|")}> [--n <n[,n...]>] [--runs 7] [--warmup 2] [--oracle full|sample|off] [--threads <n>] [--out <dir>] [--keep] [--profile <queryId>] [--budget-ms <ms>]`);
    return 2;
  }
  if (values.oracle !== undefined && !["full", "sample", "off"].includes(values.oracle)) {
    console.error("--oracle must be full, sample or off");
    return 2;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const ns = values.n?.split(",").map(Number);
  const budgetMs = values["budget-ms"] === undefined ? undefined : Number(values["budget-ms"]);
  const scenario = budgetMs !== undefined && "budgetMs" in sc ? { ...sc, budgetMs } : sc;
  const result = await runScenario(scenario, {
    ...(ns === undefined ? {} : { ns }),
    runs: Number(values.runs),
    warmup: Number(values.warmup),
    ...(values.oracle === undefined ? {} : { oracle: values.oracle as OracleMode }),
    threads: values.threads === undefined ? Math.max(1, Math.floor(os.availableParallelism() / 2)) : Number(values.threads),
    outDir: values.out ?? path.join(import.meta.dirname, "results", stamp),
    keep: values.keep,
    ...(values.profile === undefined ? {} : { profile: values.profile }),
    log: (line) => console.log(line),
  });
  console.log(`\n${fs.readFileSync(result.summaryPath, "utf8")}`);
  console.log(`wrote ${result.outDir}`);
  return result.mismatches > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
