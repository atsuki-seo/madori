import { Worker } from "node:worker_threads";
import { BLOCK, matchWords, pageFromBits, sortKey, walkSteps } from "./columnar.ts";
import type { Evaluation, MatchBits } from "./columnar.ts";
import { BudgetExceeded, combineHitHashes } from "./model.ts";
import type {
  BlockSummaries,
  Budget,
  Corpus,
  NumField,
  Query,
  QueryResult,
  ShapeChunk,
  ShapeFact,
  ShapeFacts,
  ShapePattern,
  SortIndex,
  SortIndexes,
  ValueBitmaps,
} from "./model.ts";
import { newFact } from "./facts.ts";
import { Ticker } from "./shape.ts";
import { logicalParts, walkParts } from "./sorted.ts";
import type { Part } from "./sorted.ts";
import { WORKER_EXEC_ARGV } from "./synth.ts";

export interface PoolTask {
  readonly corpus: Omit<Corpus, "shapes">;
  readonly shapeCount: number;
  readonly shapes: { readonly file: string } | { readonly chunks: readonly ShapeChunk[] };
  readonly bitmaps?: ValueBitmaps;
  readonly summaries?: BlockSummaries;
  readonly sorts?: SortIndexes;
}

type RowRange = { readonly start: number; readonly end: number };

export type PartRequest =
  | { readonly type: "run"; readonly query: Query; readonly range: RowRange; readonly budgetMs: number; readonly hitHash: boolean; readonly facts?: ShapeFacts }
  | {
      readonly type: "evaluate";
      readonly query: Pick<Query, "id" | "where">;
      readonly range: RowRange;
      readonly budgetMs: number;
      readonly hitHash: boolean;
      readonly facts?: ShapeFacts;
      readonly out: MatchBits;
    }
  | { readonly type: "count"; readonly queryId: string; readonly field: NumField; readonly parts: readonly Part[]; readonly budgetMs: number; readonly bits: Uint32Array };

export type PartReply =
  | { readonly type: "ready" }
  | { readonly type: "part"; readonly result: QueryResult }
  | { readonly type: "evaluated"; readonly evaluation: Evaluation }
  | { readonly type: "counts"; readonly counts: readonly number[] }
  | { readonly type: "budget"; readonly queryId: string }
  | { readonly type: "failed"; readonly message: string };

export interface PoolOptions {
  readonly threads: number;
  readonly shapeFile?: string;
  readonly bitmaps?: ValueBitmaps;
  readonly summaries?: BlockSummaries;
  readonly sorts?: SortIndexes;
}

export interface PoolRunOptions {
  readonly hitHash?: boolean;
  readonly facts?: ShapeFacts;
}

// Merging deep pages from every part ran the main thread out of V8 heap at 65M rows, so a deep page runs on one worker.
export const DEEP_PAGE = 65_536;

const WORKER_URL = new URL("./parallel-worker.ts", import.meta.url);

type Reply = Exclude<PartReply, { type: "ready" | "budget" | "failed" }>;
type Settled = Exclude<PartReply, { type: "ready" }>;
type Waiting = { resolve(r: Settled): void; reject(e: Error): void };

class Lane {
  readonly #worker: Worker;
  #waiting: Waiting | null = null;
  readonly exited: Promise<void>;

  private constructor(worker: Worker) {
    this.#worker = worker;
    this.exited = new Promise((resolve) => worker.once("exit", () => resolve()));
  }

  static start(task: PoolTask): Promise<Lane> {
    const worker = new Worker(WORKER_URL, { workerData: task, execArgv: WORKER_EXEC_ARGV });
    const lane = new Lane(worker);
    return new Promise<Lane>((resolve, reject) => {
      worker.once("error", reject);
      worker.once("message", (m: PartReply) => {
        worker.off("error", reject);
        if (m.type !== "ready") return reject(new Error("unexpected first message from a query worker"));
        worker.on("message", (r: Settled) => lane.#settle((w) => w.resolve(r)));
        worker.on("error", (e) => lane.#settle((w) => w.reject(e)));
        resolve(lane);
      });
    }).catch(async (e: unknown) => {
      await worker.terminate();
      throw e;
    });
  }

  #settle(f: (w: Waiting) => void): void {
    const w = this.#waiting;
    this.#waiting = null;
    if (w !== null) f(w);
  }

  run(req: PartRequest): Promise<Settled> {
    return new Promise((resolve, reject) => {
      this.#waiting = { resolve, reject };
      this.#worker.postMessage(req);
    });
  }

  close(): Promise<void> {
    this.#worker.postMessage({ type: "close" });
    return this.exited;
  }
}

function splitRanges(n: number, parts: number): { start: number; end: number }[] {
  const blocks = Math.ceil(n / BLOCK);
  const count = Math.max(1, Math.min(parts, blocks));
  return Array.from({ length: count }, (_, i) => ({
    start: Math.floor((i * blocks) / count) * BLOCK,
    end: Math.min(n, Math.floor(((i + 1) * blocks) / count) * BLOCK),
  }));
}

interface Planned {
  readonly sorts: SortIndexes;
  readonly bits: Uint32Array;
}

export class QueryPool {
  readonly #corpus: Corpus;
  readonly #lanes: readonly Lane[];
  readonly #planned: Planned | null;
  #tail: Promise<unknown> = Promise.resolve();

  private constructor(corpus: Corpus, lanes: readonly Lane[], planned: Planned | null) {
    this.#corpus = corpus;
    this.#lanes = lanes;
    this.#planned = planned;
  }

  static async create(corpus: Corpus, opts: PoolOptions): Promise<QueryPool> {
    if (!Number.isInteger(opts.threads) || opts.threads < 1) throw new Error("threads must be a positive integer");
    if (!(corpus.shapeOf.buffer instanceof SharedArrayBuffer)) throw new Error("QueryPool needs a corpus built with shared: true");
    const { shapes, ...fields } = corpus;
    const planned: Planned | null =
      opts.sorts === undefined ? null : { sorts: opts.sorts, bits: new Uint32Array(new SharedArrayBuffer(matchWords(corpus.n) * 4)) };
    const task: PoolTask = {
      corpus: fields,
      shapeCount: shapes.count,
      shapes: opts.shapeFile === undefined ? { chunks: [...shapes.chunks()] } : { file: opts.shapeFile },
      ...(opts.bitmaps === undefined ? {} : { bitmaps: opts.bitmaps }),
      ...(opts.summaries === undefined ? {} : { summaries: opts.summaries }),
      ...(planned === null ? {} : { sorts: planned.sorts }),
    };
    const started = await Promise.allSettled(Array.from({ length: opts.threads }, () => Lane.start(task)));
    const lanes = started.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const failed = started.find((s): s is PromiseRejectedResult => s.status === "rejected");
    if (failed !== undefined) {
      await Promise.all(lanes.map((l) => l.close()));
      throw failed.reason;
    }
    return new QueryPool(corpus, lanes, planned);
  }

  run(q: Query, budget: Budget, opts: PoolRunOptions = {}): Promise<QueryResult> {
    const planned = this.#planned;
    return this.#queue(() => (planned === null ? this.#runNow(q, budget, opts) : this.#runPlanned(q, budget, opts, planned)));
  }

  promote(pattern: ShapePattern, budget: Budget): Promise<ShapeFact> {
    return this.#queue(() => this.#promoteNow(pattern, budget));
  }

  #queue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(job);
    this.#tail = result.catch(() => {});
    return result;
  }

  // performance.now() counts from each thread's own start, so a deadline cannot cross threads; the remaining time can.
  #remaining(budget: Budget): number {
    return budget.deadline - performance.now();
  }

  async #fanOut(queryId: string, reqs: readonly PartRequest[]): Promise<Reply[]> {
    const settled = await Promise.allSettled(reqs.map((req, i) => (this.#lanes[i] as Lane).run(req)));
    const done: Reply[] = [];
    let overrun = false;
    for (const p of settled) {
      if (p.status === "rejected") throw p.reason;
      if (p.value.type === "failed") throw new Error(p.value.message);
      if (p.value.type === "budget") overrun = true;
      else done.push(p.value);
    }
    if (overrun) throw new BudgetExceeded(queryId);
    return done;
  }

  async #evaluate(query: Pick<Query, "id" | "where">, budget: Budget, opts: PoolRunOptions, out: MatchBits): Promise<Evaluation[]> {
    const budgetMs = this.#remaining(budget);
    const hitHash = opts.hitHash ?? true;
    const withFacts = opts.facts === undefined ? {} : { facts: opts.facts };
    const ranges = splitRanges(this.#corpus.n, this.#lanes.length);
    const replies = await this.#fanOut(query.id, ranges.map((range) => ({ type: "evaluate", query, range, budgetMs, hitHash, ...withFacts, out })));
    return replies.map((r) => (r as Reply & { type: "evaluated" }).evaluation);
  }

  async #promoteNow(pattern: ShapePattern, budget: Budget): Promise<ShapeFact> {
    const out = newFact(this.#corpus.n, true);
    await this.#evaluate({ id: "promote", where: { op: "shape", pattern } }, budget, { hitHash: false }, out);
    return out;
  }

  async #runNow(q: Query, budget: Budget, opts: PoolRunOptions): Promise<QueryResult> {
    const offset = Math.max(0, q.offset);
    const limit = Math.max(0, q.limit);
    const budgetMs = this.#remaining(budget);
    const hitHash = opts.hitHash ?? true;
    const withFacts = opts.facts === undefined ? {} : { facts: opts.facts };
    if (offset + limit > DEEP_PAGE) {
      const [whole] = await this.#fanOut(q.id, [{ type: "run", query: q, range: { start: 0, end: this.#corpus.n }, budgetMs, hitHash, ...withFacts }]);
      return (whole as Reply & { type: "part" }).result;
    }
    const query: Query = { ...q, offset: 0, limit: limit === 0 ? 0 : offset + limit };
    const ranges = splitRanges(this.#corpus.n, this.#lanes.length);
    const done = (await this.#fanOut(q.id, ranges.map((range) => ({ type: "run", query, range, budgetMs, hitHash, ...withFacts })))).map(
      (r) => (r as Reply & { type: "part" }).result,
    );
    return this.#merged(done, this.#page(q, done, offset, limit));
  }

  #merged(parts: readonly Evaluation[], ids: number[]): QueryResult {
    const count = parts.reduce((s, r) => s + r.count, 0);
    const digests = parts.flatMap((r) => (r.hitHash === undefined ? [] : [r.hitHash]));
    return digests.length === parts.length ? { count, ids, hitHash: combineHitHashes(digests) } : { count, ids };
  }

  async #runPlanned(q: Query, budget: Budget, opts: PoolRunOptions, planned: Planned): Promise<QueryResult> {
    const parts = await this.#evaluate(q, budget, opts, { T: planned.bits });
    const count = parts.reduce((s, r) => s + r.count, 0);
    const ticker = new Ticker(q.id, budget.deadline);
    const page = pageFromBits(this.#corpus, q, planned.bits, count, planned.sorts, ticker);
    return this.#merged(parts, "ids" in page ? page.ids : await this.#walk(q, page.walk, count, planned.bits, ticker, budget));
  }

  async #walk(q: Query, s: SortIndex, count: number, bits: Uint32Array, ticker: Ticker, budget: Budget): Promise<number[]> {
    const c = this.#corpus;
    const threads = this.#lanes.length;
    const offset = Math.max(0, q.offset);
    const dir = (q.orderBy as NonNullable<Query["orderBy"]>).dir;
    if (walkSteps(c.n, count, offset + q.limit) <= c.n / threads) {
      const ids = walkParts(c, s, logicalParts(c, s, dir, 1), 0, offset, q.limit, bits, ticker, (2 * c.n) / threads);
      if (ids !== null) return ids;
    }
    const parts = logicalParts(c, s, dir, threads * 8);
    const budgetMs = this.#remaining(budget);
    const replies = await this.#fanOut(
      q.id,
      this.#lanes.map((_, i) => ({ type: "count", queryId: q.id, field: s.field, parts: parts.filter((_, j) => j % threads === i), budgetMs, bits })),
    );
    const counts: number[] = [];
    replies.forEach((r, i) => (r as Reply & { type: "counts" }).counts.forEach((k, j) => (counts[i + j * threads] = k)));
    let seen = 0;
    let at = 0;
    while (at < parts.length && seen + (counts[at] as number) <= offset) seen += counts[at++] as number;
    return walkParts(c, s, parts, at, offset - seen, q.limit, bits, ticker, Infinity) as number[];
  }

  #page(q: Query, parts: readonly QueryResult[], offset: number, limit: number): number[] {
    const ids = parts.flatMap((r) => r.ids);
    if (q.orderBy !== undefined) {
      const keyOf = sortKey(this.#corpus, q.orderBy);
      const keys = new Map(ids.map((id) => [id, keyOf(id)]));
      ids.sort((a, b) => (keys.get(a) as number) - (keys.get(b) as number) || a - b);
    }
    return ids.slice(offset, offset + limit);
  }

  async close(): Promise<void> {
    await Promise.all(this.#lanes.map((l) => l.close()));
  }
}
