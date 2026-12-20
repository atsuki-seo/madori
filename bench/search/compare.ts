import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildBitmaps, bitmapBytes } from "./bitmaps.ts";
import { runQuery, type RunOptions } from "./columnar.ts";
import { factBytes, noFacts, withFact } from "./facts.ts";
import {
  BudgetExceeded,
  type BlockSummaries,
  type Corpus,
  type Pred,
  type Query,
  type QueryResult,
  type ShapeFact,
  type ShapeForm,
  type ShapePattern,
  type SortIndexes,
  type ValueBitmaps,
} from "./model.ts";
import { QueryPool } from "./parallel.ts";
import { percentile } from "./report.ts";
import {
  adversarialShapeQueries,
  attributeQueries,
  CALIBRATION_IDS,
  calibrate,
  FILTERED_DEEP_PAGE,
  filteredDeepPage,
  orHeavy,
  SCENARIOS,
  shapeQueries,
  type SynthKnobs,
} from "./scenarios.ts";
import { factKey } from "./shape.ts";
import { openShapeStore, writeShapeStore } from "./shape-file.ts";
import { buildSortIndexes, sortIndexBytes } from "./sorted.ts";
import { buildBlockSummaries, summaryBytes } from "./summaries.ts";
import { buildCorpusParallel, synthesize, type BuiltCorpus } from "./synth.ts";

export const VARIANTS = [
  "base",
  "bitmaps",
  "adjacency",
  "parallel",
  "all",
  "popcount",
  "blocks",
  "sorted",
  "plan",
  "plan-all",
  "compact",
  "compact+cache",
  "full",
] as const;
export type Variant = (typeof VARIANTS)[number];

const FORM: Readonly<Record<Variant, ShapeForm>> = {
  base: "links",
  bitmaps: "links",
  parallel: "links",
  popcount: "links",
  blocks: "links",
  sorted: "links",
  plan: "links",
  adjacency: "adjacency",
  all: "adjacency",
  "plan-all": "adjacency",
  compact: "compact",
  "compact+cache": "compact",
  full: "compact",
};

const NO_DIGEST: readonly Variant[] = ["popcount", "plan", "plan-all", "full"];

interface Plan {
  readonly sorts: SortIndexes;
  readonly summaries: BlockSummaries;
}

interface Engines {
  readonly shapeBytes: ReadonlyMap<ShapeForm, number>;
  run(v: Variant, q: Query, budgetMs: number, check: boolean): Promise<QueryResult | null>;
  promote(p: ShapePattern, budgetMs: number): Promise<ShapeFact>;
  close(): Promise<void>;
}

interface Built {
  readonly corpus: Corpus;
  readonly shapeBytes: number;
  readonly file?: string;
  close(): void;
}

async function build(k: SynthKnobs, form: ShapeForm, opts: { threads: number; dir?: string }, log: (s: string) => void): Promise<Built> {
  const t0 = performance.now();
  if (opts.dir === undefined || form === "compact") {
    const b = await buildCorpusParallel(k, { threads: opts.threads, shared: true, form });
    log(`built n=${k.n} shapes=${form} in memory in ${((performance.now() - t0) / 1000).toFixed(1)} s, shapes ${(b.shapeBytes / 2 ** 20).toFixed(0)} MiB`);
    return { corpus: b.corpus, shapeBytes: b.shapeBytes, close: () => b.close() };
  }
  const parts = path.join(opts.dir, `parts-${form}`);
  const b: BuiltCorpus = await buildCorpusParallel(k, { threads: opts.threads, shared: true, form, shapeFile: parts });
  const file = path.join(opts.dir, `shapes-${form}.bin`);
  writeShapeStore(b.corpus.shapes, file);
  b.close();
  for (const f of fs.readdirSync(opts.dir)) if (f.startsWith(`parts-${form}`)) fs.rmSync(path.join(opts.dir, f));
  const store = openShapeStore(file);
  const bytes = fs.statSync(file).size;
  log(`built n=${k.n} shapes=${form} on disk in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(bytes / 2 ** 20).toFixed(0)} MiB`);
  return { corpus: { ...b.corpus, shapes: store }, shapeBytes: bytes, file, close: () => store.close() };
}

async function engines(variants: readonly Variant[], k: SynthKnobs, opts: { threads: number; synthThreads: number; dir?: string }, log: (s: string) => void): Promise<Engines> {
  const builds = new Map<ShapeForm, Built>();
  for (const form of new Set(variants.map((v) => FORM[v]))) {
    builds.set(form, await build(k, form, { threads: opts.synthThreads, ...(opts.dir === undefined ? {} : { dir: opts.dir }) }, log));
  }
  const corpusOf = (form: ShapeForm): Built => builds.get(form) as Built;
  const has = (...vs: Variant[]) => vs.some((v) => variants.includes(v));
  const bitmapsByForm = new Map<ShapeForm, ValueBitmaps>();
  const bitmapsOf = (form: ShapeForm): ValueBitmaps => {
    const seen = bitmapsByForm.get(form);
    if (seen !== undefined) return seen;
    const t0 = performance.now();
    const bm = buildBitmaps(corpusOf(form).corpus, { shared: true });
    log(`bitmaps for ${form} in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(bitmapBytes(bm) / 2 ** 20).toFixed(0)} MiB`);
    bitmapsByForm.set(form, bm);
    return bm;
  };
  const plans = new Map<ShapeForm, Plan>();
  const planOf = (form: ShapeForm): Plan => {
    const seen = plans.get(form);
    if (seen !== undefined) return seen;
    const c = corpusOf(form).corpus;
    const t0 = performance.now();
    const sorts = buildSortIndexes(c, { shared: true });
    const t1 = performance.now();
    const summaries = buildBlockSummaries(c);
    log(
      `${form} sort permutations in ${((t1 - t0) / 1000).toFixed(2)} s, ${(sortIndexBytes(sorts) / 2 ** 20).toFixed(0)} MiB; block summaries in ${((performance.now() - t1) / 1000).toFixed(2)} s, ${(summaryBytes(summaries) / 2 ** 10).toFixed(0)} KiB`,
    );
    const plan = { sorts, summaries };
    plans.set(form, plan);
    return plan;
  };
  const plainBitmaps = has("bitmaps") ? bitmapsOf("links") : undefined;
  const plainPlan = has("blocks", "sorted", "plan") ? planOf("links") : null;
  const poolFor = (form: ShapeForm, bitmaps: ValueBitmaps | undefined, plan: Plan | null) => {
    const b = corpusOf(form);
    return QueryPool.create(b.corpus, {
      threads: opts.threads,
      ...(b.file === undefined ? {} : { shapeFile: b.file }),
      ...(bitmaps === undefined ? {} : { bitmaps }),
      ...(plan === null ? {} : plan),
    });
  };
  const parallel = has("parallel") ? await poolFor("links", undefined, null) : null;
  const all = has("all") ? await poolFor("adjacency", bitmapsOf("adjacency"), null) : null;
  const planAll = has("plan-all") ? await poolFor("adjacency", bitmapsOf("adjacency"), planOf("adjacency")) : null;
  const compact = has("compact", "compact+cache") ? await poolFor("compact", bitmapsOf("compact"), null) : null;
  const full = has("full") ? await poolFor("compact", bitmapsOf("compact"), planOf("compact")) : null;
  const promoter = compact ?? full;
  let facts = promoter === null ? null : noFacts(corpusOf("compact").corpus);
  const guard = async (f: () => QueryResult | Promise<QueryResult>): Promise<QueryResult | null> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof BudgetExceeded) return null;
      throw e;
    }
  };
  return {
    shapeBytes: new Map([...builds].map(([form, b]) => [form, b.shapeBytes])),
    run: (v, q, budgetMs, check) => {
      const budget = { deadline: performance.now() + budgetMs };
      const hitHash = check || !NO_DIGEST.includes(v);
      const linksRun = (o: RunOptions) => guard(() => runQuery(corpusOf("links").corpus, q, budget, { ...o, hitHash }));
      switch (v) {
        case "base":
        case "popcount":
          return linksRun({});
        case "bitmaps":
          return linksRun({ bitmaps: plainBitmaps! });
        case "blocks":
          return linksRun({ summaries: plainPlan!.summaries });
        case "sorted":
          return linksRun({ sorts: plainPlan!.sorts });
        case "plan":
          return linksRun(plainPlan!);
        case "adjacency":
          return guard(() => runQuery(corpusOf("adjacency").corpus, q, budget, { hitHash }));
        case "parallel":
          return guard(() => parallel!.run(q, budget, { hitHash }));
        case "all":
          return guard(() => all!.run(q, budget, { hitHash }));
        case "plan-all":
          return guard(() => planAll!.run(q, budget, { hitHash }));
        case "compact":
          return guard(() => compact!.run(q, budget, { hitHash }));
        case "compact+cache":
          return guard(() => compact!.run(q, budget, { hitHash, facts: facts! }));
        case "full":
          return guard(() => full!.run(q, budget, { hitHash, facts: facts! }));
      }
    },
    promote: async (p, budgetMs) => {
      if (promoter === null || facts === null) throw new Error("promotion needs a compact variant");
      const fact = await promoter.promote(p, { deadline: performance.now() + budgetMs });
      facts = withFact(facts, p, fact);
      return fact;
    },
    close: async () => {
      await parallel?.close();
      await all?.close();
      await planAll?.close();
      await compact?.close();
      await full?.close();
      for (const b of builds.values()) b.close();
    },
  };
}

function shapeLeaves(p: Pred): ShapePattern[] {
  switch (p.op) {
    case "and":
    case "or":
      return p.of.flatMap(shapeLeaves);
    case "not":
      return shapeLeaves(p.of);
    case "shape":
      return [p.pattern];
    default:
      return [];
  }
}

interface PromoteRow {
  readonly n: number;
  readonly pattern: string;
  readonly queries: readonly string[];
  readonly timesMs: readonly number[];
  readonly factBytes: number;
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
  readonly poolSize?: number;
  readonly queries?: readonly string[];
  readonly outDir: string;
  readonly log: (s: string) => void;
}): Promise<{ rows: Row[]; promotions: PromoteRow[]; shapeBytes: ShapeBytesRow[]; mismatches: number }> {
  const sc = SCENARIOS.find((s) => s.id === "realistic-query");
  if (sc === undefined || sc.kind !== "query") throw new Error("realistic-query is missing");
  const data: SynthKnobs = opts.poolSize === undefined ? sc.data : { ...sc.data, uniqueShapes: false, poolSize: opts.poolSize };
  const cal = calibrate(synthesize({ ...data, n: Math.max(data.n, CALIBRATION_IDS) }, { first: 0, count: CALIBRATION_IDS }));
  fs.mkdirSync(opts.outDir, { recursive: true });
  const jsonl = path.join(opts.outDir, "compare.jsonl");
  fs.writeFileSync(jsonl, "");
  const rows: Row[] = [];
  const promotions: PromoteRow[] = [];
  const shapeBytes: ShapeBytesRow[] = [];
  const startLoad = os.loadavg();
  for (const n of opts.ns) {
    const k: SynthKnobs = { ...data, n };
    const dir = opts.disk ? fs.mkdtempSync(path.join(os.tmpdir(), "madori-compare-")) : undefined;
    const e = await engines(opts.variants, k, { threads: opts.threads, synthThreads: opts.synthThreads, ...(dir === undefined ? {} : { dir }) }, opts.log);
    try {
      for (const [form, bytes] of e.shapeBytes) {
        const row: ShapeBytesRow = { n, form, bytes, shapes: opts.poolSize ?? n };
        shapeBytes.push(row);
        fs.appendFileSync(jsonl, `${JSON.stringify({ shapeBytes: row })}\n`);
      }
      const wanted = (id: string) => opts.queries === undefined || opts.queries.includes(id);
      const deep: Query[] = [];
      if (wanted(FILTERED_DEEP_PAGE)) {
        const matches = await e.run(opts.variants[0]!, { id: "A6-count", where: orHeavy(cal), offset: 0, limit: 0 }, opts.budgetMs, true);
        deep.push(filteredDeepPage(cal, matches?.count ?? 0));
      }
      const queries = [...attributeQueries(n, cal), ...deep, ...shapeQueries(cal), ...adversarialShapeQueries()].filter((x) => wanted(x.id));
      if (opts.variants.includes("compact+cache") || opts.variants.includes("full")) {
        const byKey = new Map<string, { pattern: ShapePattern; queries: string[] }>();
        for (const q of queries) {
          for (const p of shapeLeaves(q.where)) {
            const key = factKey(p);
            const entry = byKey.get(key) ?? { pattern: p, queries: [] };
            entry.queries.push(q.id);
            byKey.set(key, entry);
          }
        }
        for (const [key, { pattern, queries: ids }] of byKey) {
          const timesMs: number[] = [];
          let bytes = 0;
          for (let r = 0; r < opts.warmup + opts.runs; r++) {
            const t0 = performance.now();
            const fact = await e.promote(pattern, opts.budgetMs);
            const ms = performance.now() - t0;
            bytes = factBytes(fact);
            if (r >= opts.warmup) timesMs.push(ms);
          }
          const row: PromoteRow = { n, pattern: key, queries: ids, timesMs, factBytes: bytes };
          promotions.push(row);
          fs.appendFileSync(jsonl, `${JSON.stringify({ promote: row })}\n`);
          opts.log(`n=${n} promote ${ids.join(",")}: p50 ${percentile([...timesMs].sort((a, b) => a - b), 50).toFixed(1)} ms, ${(bytes / 2 ** 20).toFixed(1)} MiB`);
        }
      }
      for (const q of queries) {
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
  fs.writeFileSync(path.join(opts.outDir, "summary.md"), summary(rows, promotions, shapeBytes, opts, startLoad, os.loadavg()));
  return { rows, promotions, shapeBytes, mismatches: rows.reduce((s, r) => s + r.mismatches, 0) };
}

interface ShapeBytesRow {
  readonly n: number;
  readonly form: ShapeForm;
  readonly bytes: number;
  readonly shapes: number;
}

function summary(
  rows: readonly Row[],
  promotions: readonly PromoteRow[],
  shapeBytes: readonly ShapeBytesRow[],
  opts: { variants: readonly Variant[]; runs: number; warmup: number; threads: number; disk: boolean; poolSize?: number },
  startLoad: number[],
  endLoad: number[],
): string {
  const stat = (xs: readonly number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return { p50: percentile(s, 50), min: s[0] ?? Number.NaN, max: s[s.length - 1] ?? Number.NaN };
  };
  const fmt = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
  const lines = [
    "# Optimization comparison",
    "",
    `- node ${process.version}, ${os.cpus()[0]?.model ?? "unknown CPU"}, ${os.availableParallelism()} cores, ${(os.totalmem() / 2 ** 30).toFixed(0)} GiB RAM`,
    `- variants ${opts.variants.join(", ")}; pool threads ${opts.threads}; ${opts.warmup} warmup and ${opts.runs} measured rounds, engine order rotated per round; shapes ${opts.disk ? "on disk, compact ones in memory" : "in memory"}`,
    `- data: ${opts.poolSize === undefined ? "a unique shape per row" : `rows draw from a pool of ${opts.poolSize} shapes`}`,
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
  lines.push("", "| n | shape form | bytes | MiB | bytes per shape |", "| --- | --- | --- | --- | --- |");
  for (const b of shapeBytes) lines.push(`| ${b.n} | ${b.form} | ${b.bytes} | ${(b.bytes / 2 ** 20).toFixed(1)} | ${(b.bytes / b.shapes).toFixed(1)} |`);
  if (promotions.length > 0) {
    lines.push("", "| n | promoted pattern | queries | p50 ms (min-max) | fact bytes |", "| --- | --- | --- | --- | --- |");
    for (const p of promotions) {
      const s = stat(p.timesMs);
      lines.push(`| ${p.n} | \`${p.pattern}\` | ${p.queries.join(", ")} | ${fmt(s.p50)} (${fmt(s.min)}-${fmt(s.max)}) | ${p.factBytes} |`);
    }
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
      "pool-size": { type: "string" },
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
    ...(values["pool-size"] === undefined ? {} : { poolSize: Number(values["pool-size"]) }),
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
