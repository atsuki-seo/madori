import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildBitmaps, bitmapBytes } from "./bitmaps.ts";
import { runQuery, type RunOptions } from "./columnar.ts";
import { BudgetExceeded, type BlockSummaries, type Corpus, type Query, type QueryResult, type SortIndexes, type ValueBitmaps } from "./model.ts";
import { QueryPool } from "./parallel.ts";
import { percentile } from "./report.ts";
import { attributeQueries, CALIBRATION_IDS, calibrate, FILTERED_DEEP_PAGE, filteredDeepPage, orHeavy, SCENARIOS, shapeQueries, type SynthKnobs } from "./scenarios.ts";
import { openShapeStore, writeShapeStore } from "./shape-file.ts";
import { buildSortIndexes, sortIndexBytes } from "./sorted.ts";
import { buildBlockSummaries, summaryBytes } from "./summaries.ts";
import { buildCorpusParallel, synthesize, type BuiltCorpus } from "./synth.ts";

export const VARIANTS = ["base", "bitmaps", "adjacency", "parallel", "all", "popcount", "blocks", "sorted", "plan", "plan-all"] as const;
export type Variant = (typeof VARIANTS)[number];

const PLAIN: readonly Variant[] = ["base", "bitmaps", "parallel", "popcount", "blocks", "sorted", "plan"];
const NO_DIGEST: readonly Variant[] = ["popcount", "plan", "plan-all"];

interface Engines {
  run(v: Variant, q: Query, budgetMs: number, check: boolean): Promise<QueryResult | null>;
  close(): Promise<void>;
}

interface Built {
  readonly corpus: Corpus;
  readonly file?: string;
  close(): void;
}

async function build(k: SynthKnobs, adjacency: boolean, opts: { threads: number; dir?: string }, log: (s: string) => void): Promise<Built> {
  const t0 = performance.now();
  if (opts.dir === undefined) {
    const b = await buildCorpusParallel(k, { threads: opts.threads, shared: true, adjacency });
    log(`built n=${k.n} adjacency=${adjacency} in memory in ${((performance.now() - t0) / 1000).toFixed(1)} s, shapes ${(b.shapeBytes / 2 ** 20).toFixed(0)} MiB`);
    return { corpus: b.corpus, close: () => b.close() };
  }
  const parts = path.join(opts.dir, `parts-${adjacency}`);
  const b: BuiltCorpus = await buildCorpusParallel(k, { threads: opts.threads, shared: true, adjacency, shapeFile: parts });
  const file = path.join(opts.dir, `shapes-${adjacency}.bin`);
  writeShapeStore(b.corpus.shapes, file);
  b.close();
  for (const f of fs.readdirSync(opts.dir)) if (f.startsWith(`parts-${adjacency}`)) fs.rmSync(path.join(opts.dir, f));
  const store = openShapeStore(file);
  log(`built n=${k.n} adjacency=${adjacency} on disk in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(fs.statSync(file).size / 2 ** 20).toFixed(0)} MiB`);
  return { corpus: { ...b.corpus, shapes: store }, file, close: () => store.close() };
}

async function engines(variants: readonly Variant[], k: SynthKnobs, opts: { threads: number; synthThreads: number; dir?: string }, log: (s: string) => void): Promise<Engines> {
  const needPlain = variants.some((v) => PLAIN.includes(v));
  const needAdj = variants.some((v) => v === "adjacency" || v === "all" || v === "plan-all");
  const plain = needPlain ? await build(k, false, { threads: opts.synthThreads, ...(opts.dir === undefined ? {} : { dir: opts.dir }) }, log) : null;
  const adj = needAdj ? await build(k, true, { threads: opts.synthThreads, ...(opts.dir === undefined ? {} : { dir: opts.dir }) }, log) : null;
  const wantBitmaps = variants.includes("bitmaps") || variants.includes("all") || variants.includes("plan-all");
  const bitmapsOf = (b: Built | null): ValueBitmaps | undefined => {
    if (!wantBitmaps || b === null) return undefined;
    const t0 = performance.now();
    const bm = buildBitmaps(b.corpus, { shared: true });
    log(`bitmaps in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(bitmapBytes(bm) / 2 ** 20).toFixed(0)} MiB`);
    return bm;
  };
  const plainBitmaps = variants.includes("bitmaps") ? bitmapsOf(plain) : undefined;
  const adjBitmaps = variants.includes("all") || variants.includes("plan-all") ? bitmapsOf(adj) : undefined;
  const planOf = (b: Built | null, wanted: boolean): { sorts: SortIndexes; summaries: BlockSummaries } | null => {
    if (!wanted || b === null) return null;
    const t0 = performance.now();
    const sorts = buildSortIndexes(b.corpus, { shared: true });
    const t1 = performance.now();
    const summaries = buildBlockSummaries(b.corpus);
    log(
      `sort permutations in ${((t1 - t0) / 1000).toFixed(2)} s, ${(sortIndexBytes(sorts) / 2 ** 20).toFixed(0)} MiB; block summaries in ${((performance.now() - t1) / 1000).toFixed(2)} s, ${(summaryBytes(summaries) / 2 ** 10).toFixed(0)} KiB`,
    );
    return { sorts, summaries };
  };
  const plainPlan = planOf(plain, variants.some((v) => v === "blocks" || v === "sorted" || v === "plan"));
  const adjPlan = planOf(adj, variants.includes("plan-all"));
  const poolFor = (b: Built, bitmaps: ValueBitmaps | undefined, plan: { sorts: SortIndexes; summaries: BlockSummaries } | null) =>
    QueryPool.create(b.corpus, {
      threads: opts.threads,
      ...(b.file === undefined ? {} : { shapeFile: b.file }),
      ...(bitmaps === undefined ? {} : { bitmaps }),
      ...(plan === null ? {} : plan),
    });
  const parallel = variants.includes("parallel") && plain !== null ? await poolFor(plain, undefined, null) : null;
  const all = variants.includes("all") && adj !== null ? await poolFor(adj, adjBitmaps, null) : null;
  const planAll = variants.includes("plan-all") && adj !== null ? await poolFor(adj, adjBitmaps, adjPlan) : null;
  const guard = async (f: () => QueryResult | Promise<QueryResult>): Promise<QueryResult | null> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof BudgetExceeded) return null;
      throw e;
    }
  };
  return {
    run: (v, q, budgetMs, check) => {
      const budget = { deadline: performance.now() + budgetMs };
      const hitHash = check || !NO_DIGEST.includes(v);
      const plainRun = (o: RunOptions) => guard(() => runQuery(plain!.corpus, q, budget, { ...o, hitHash }));
      switch (v) {
        case "base":
          return plainRun({});
        case "bitmaps":
          return plainRun({ bitmaps: plainBitmaps! });
        case "adjacency":
          return guard(() => runQuery(adj!.corpus, q, budget));
        case "parallel":
          return guard(() => parallel!.run(q, budget));
        case "all":
          return guard(() => all!.run(q, budget));
        case "popcount":
          return plainRun({});
        case "blocks":
          return plainRun({ summaries: plainPlan!.summaries });
        case "sorted":
          return plainRun({ sorts: plainPlan!.sorts });
        case "plan":
          return plainRun(plainPlan!);
        case "plan-all":
          return guard(() => planAll!.run(q, budget, { hitHash }));
      }
    },
    close: async () => {
      await parallel?.close();
      await all?.close();
      await planAll?.close();
      plain?.close();
      adj?.close();
    },
  };
}

interface Row {
  readonly n: number;
  readonly query: string;
  readonly variant: Variant;
  readonly timesMs: readonly number[];
  readonly count: number | null;
  readonly mismatches: number;
  readonly overruns: number;
}

const same = (a: QueryResult, b: QueryResult) =>
  a.count === b.count && (a.hitHash === undefined || b.hitHash === undefined || a.hitHash === b.hitHash) && a.ids.length === b.ids.length && a.ids.every((id, i) => id === b.ids[i]);

export async function compare(opts: {
  readonly ns: readonly number[];
  readonly variants: readonly Variant[];
  readonly runs: number;
  readonly warmup: number;
  readonly threads: number;
  readonly synthThreads: number;
  readonly budgetMs: number;
  readonly disk: boolean;
  readonly queries?: readonly string[];
  readonly outDir: string;
  readonly log: (s: string) => void;
}): Promise<{ rows: Row[]; mismatches: number }> {
  const sc = SCENARIOS.find((s) => s.id === "realistic-query");
  if (sc === undefined || sc.kind !== "query") throw new Error("realistic-query is missing");
  const cal = calibrate(synthesize({ ...sc.data, n: Math.max(sc.data.n, CALIBRATION_IDS) }, { first: 0, count: CALIBRATION_IDS }));
  fs.mkdirSync(opts.outDir, { recursive: true });
  const jsonl = path.join(opts.outDir, "compare.jsonl");
  fs.writeFileSync(jsonl, "");
  const rows: Row[] = [];
  const startLoad = os.loadavg();
  for (const n of opts.ns) {
    const k: SynthKnobs = { ...sc.data, n };
    const dir = opts.disk ? fs.mkdtempSync(path.join(os.tmpdir(), "madori-compare-")) : undefined;
    const e = await engines(opts.variants, k, { threads: opts.threads, synthThreads: opts.synthThreads, ...(dir === undefined ? {} : { dir }) }, opts.log);
    try {
      const wanted = (id: string) => opts.queries === undefined || opts.queries.includes(id);
      const deep: Query[] = [];
      if (wanted(FILTERED_DEEP_PAGE)) {
        const matches = await e.run(opts.variants[0]!, { id: "A6-count", where: orHeavy(cal), offset: 0, limit: 0 }, opts.budgetMs, true);
        deep.push(filteredDeepPage(cal, matches?.count ?? 0));
      }
      for (const q of [...attributeQueries(n, cal), ...deep, ...shapeQueries(cal)].filter((x) => wanted(x.id))) {
        const times = new Map<Variant, number[]>(opts.variants.map((v) => [v, []]));
        const mism = new Map<Variant, number>(opts.variants.map((v) => [v, 0]));
        const over = new Map<Variant, number>(opts.variants.map((v) => [v, 0]));
        let reference: QueryResult | null = null;
        for (const v of opts.variants) {
          const res = await e.run(v, q, opts.budgetMs, true);
          if (res === null) continue;
          if (reference === null) reference = res;
          else if (!same(res, reference)) {
            mism.set(v, mism.get(v)! + 1);
            opts.log(`MISMATCH n=${n} ${q.id} ${v} check: count ${res.count} vs ${reference.count}`);
          }
        }
        const rounds = opts.warmup + opts.runs;
        for (let r = 0; r < rounds; r++) {
          const order = opts.variants.map((_, i) => opts.variants[(i + r) % opts.variants.length]!);
          for (const v of order) {
            const t0 = performance.now();
            const res = await e.run(v, q, opts.budgetMs, false);
            const ms = performance.now() - t0;
            if (r < opts.warmup) continue;
            times.get(v)!.push(ms);
            if (res === null) over.set(v, over.get(v)! + 1);
            else if (reference === null) reference = res;
            else if (!same(res, reference)) {
              mism.set(v, mism.get(v)! + 1);
              opts.log(`MISMATCH n=${n} ${q.id} ${v}: count ${res.count} vs ${reference.count}`);
            }
          }
        }
        for (const v of opts.variants) {
          const row: Row = { n, query: q.id, variant: v, timesMs: times.get(v)!, count: reference?.count ?? null, mismatches: mism.get(v)!, overruns: over.get(v)! };
          rows.push(row);
          fs.appendFileSync(jsonl, `${JSON.stringify(row)}\n`);
        }
        const base = percentile([...times.get(opts.variants[0]!)!].sort((a, b) => a - b), 50);
        opts.log(
          `n=${n} ${q.id}: ${opts.variants.map((v) => `${v} ${percentile([...times.get(v)!].sort((a, b) => a - b), 50).toFixed(1)} ms (x${(base / percentile([...times.get(v)!].sort((a, b) => a - b), 50)).toFixed(1)})`).join(", ")}`,
        );
      }
    } finally {
      await e.close();
      if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  fs.writeFileSync(path.join(opts.outDir, "summary.md"), summary(rows, opts, startLoad, os.loadavg()));
  return { rows, mismatches: rows.reduce((s, r) => s + r.mismatches, 0) };
}

function summary(rows: readonly Row[], opts: { variants: readonly Variant[]; runs: number; warmup: number; threads: number; disk: boolean }, startLoad: number[], endLoad: number[]): string {
  const stat = (xs: readonly number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return { p50: percentile(s, 50), min: s[0] ?? Number.NaN, max: s[s.length - 1] ?? Number.NaN };
  };
  const fmt = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
  const lines = [
    "# Optimization comparison",
    "",
    `- node ${process.version}, ${os.cpus()[0]?.model ?? "unknown CPU"}, ${os.availableParallelism()} cores, ${(os.totalmem() / 2 ** 30).toFixed(0)} GiB RAM`,
    `- variants ${opts.variants.join(", ")}; pool threads ${opts.threads}; ${opts.warmup} warmup and ${opts.runs} measured rounds, engine order rotated per round; shapes ${opts.disk ? "on disk" : "in memory"}`,
    `- load average at start ${startLoad.map((x) => x.toFixed(2)).join(" ")}, at end ${endLoad.map((x) => x.toFixed(2)).join(" ")}`,
    "",
    `| n | query | count | ${opts.variants.map((v) => `${v} p50 ms (min-max)`).join(" | ")} | ${opts.variants.slice(1).map((v) => `${v} speedup`).join(" | ")} | mismatches | overruns |`,
    `| --- | --- | --- | ${opts.variants.map(() => "---").join(" | ")} | ${opts.variants.slice(1).map(() => "---").join(" | ")} | --- | --- |`,
  ];
  const keys = [...new Set(rows.map((r) => `${r.n}\u0000${r.query}`))];
  for (const key of keys) {
    const group = rows.filter((r) => `${r.n}\u0000${r.query}` === key);
    const by = new Map(group.map((r) => [r.variant, r]));
    const base = stat(by.get(opts.variants[0]!)!.timesMs).p50;
    const first = group[0]!;
    lines.push(
      `| ${first.n} | ${first.query} | ${first.count ?? "-"} | ${opts.variants
        .map((v) => {
          const s = stat(by.get(v)!.timesMs);
          return `${fmt(s.p50)} (${fmt(s.min)}-${fmt(s.max)})`;
        })
        .join(" | ")} | ${opts.variants
        .slice(1)
        .map((v) => `x${(base / stat(by.get(v)!.timesMs).p50).toFixed(1)}`)
        .join(" | ")} | ${group.reduce((s, r) => s + r.mismatches, 0)} | ${group.reduce((s, r) => s + r.overruns, 0)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      n: { type: "string", default: "1000000" },
      variants: { type: "string", default: VARIANTS.join(",") },
      runs: { type: "string", default: "7" },
      warmup: { type: "string", default: "2" },
      threads: { type: "string" },
      "synth-threads": { type: "string" },
      "budget-ms": { type: "string", default: "300000" },
      disk: { type: "boolean", default: false },
      queries: { type: "string" },
      out: { type: "string" },
    },
  });
  const variants = values.variants.split(",") as Variant[];
  const unknown = variants.filter((v) => !(VARIANTS as readonly string[]).includes(v));
  if (unknown.length > 0 || variants.length === 0) {
    console.error(`--variants takes a comma list of ${VARIANTS.join(", ")}`);
    return 2;
  }
  const cores = os.availableParallelism();
  const result = await compare({
    ns: values.n.split(",").map(Number),
    variants,
    runs: Number(values.runs),
    warmup: Number(values.warmup),
    threads: values.threads === undefined ? cores : Number(values.threads),
    synthThreads: values["synth-threads"] === undefined ? cores : Number(values["synth-threads"]),
    budgetMs: Number(values["budget-ms"]),
    disk: values.disk,
    ...(values.queries === undefined ? {} : { queries: values.queries.split(",") }),
    outDir: values.out ?? path.join(import.meta.dirname, "results", `compare-${new Date().toISOString().replace(/[:.]/g, "-")}`),
    log: (s) => console.log(s),
  });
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
