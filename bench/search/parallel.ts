import { Worker } from "node:worker_threads";
import { BLOCK, sortKey } from "./columnar.ts";
import { BudgetExceeded, combineHitHashes } from "./model.ts";
import type { Budget, Corpus, Query, QueryResult, ShapeChunk, ShapeFact, ShapeFacts, ShapePattern, ValueBitmaps } from "./model.ts";
import { newFact } from "./facts.ts";
import { WORKER_EXEC_ARGV } from "./synth.ts";

export interface PoolTask {
  readonly corpus: Omit<Corpus, "shapes">;
  readonly shapeCount: number;
  readonly shapes: { readonly file: string } | { readonly chunks: readonly ShapeChunk[] };
  readonly bitmaps?: ValueBitmaps;
}

export type PartRequest =
  | {
      readonly type: "run";
      readonly query: Query;
      readonly range: { readonly start: number; readonly end: number };
      readonly budgetMs: number;
      readonly facts?: ShapeFacts;
    }
  | {
      readonly type: "fill";
      readonly pattern: ShapePattern;
      readonly range: { readonly start: number; readonly end: number };
      readonly budgetMs: number;
      readonly out: ShapeFact;
    };

export type PartReply =
  | { readonly type: "ready" }
  | { readonly type: "part"; readonly result: QueryResult }
  | { readonly type: "filled" }
  | { readonly type: "budget"; readonly queryId: string }
  | { readonly type: "failed"; readonly message: string };

export interface PoolOptions {
  readonly threads: number;
  readonly shapeFile?: string;
  readonly bitmaps?: ValueBitmaps;
}

// Merging deep pages from every part ran the main thread out of V8 heap at 65M rows, so a deep page runs on one worker.
export const DEEP_PAGE = 65_536;

const WORKER_URL = new URL("./parallel-worker.ts", import.meta.url);

type Part = Exclude<PartReply, { type: "ready" }>;
type Waiting = { resolve(r: Part): void; reject(e: Error): void };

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
        worker.on("message", (r: Part) => lane.#settle((w) => w.resolve(r)));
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

  run(req: PartRequest): Promise<Part> {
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

export class QueryPool {
  readonly #corpus: Corpus;
  readonly #lanes: readonly Lane[];
  #tail: Promise<unknown> = Promise.resolve();

  private constructor(corpus: Corpus, lanes: readonly Lane[]) {
    this.#corpus = corpus;
    this.#lanes = lanes;
  }

  static async create(corpus: Corpus, opts: PoolOptions): Promise<QueryPool> {
    if (!Number.isInteger(opts.threads) || opts.threads < 1) throw new Error("threads must be a positive integer");
    if (!(corpus.shapeOf.buffer instanceof SharedArrayBuffer)) throw new Error("QueryPool needs a corpus built with shared: true");
    const { shapes, ...fields } = corpus;
    const task: PoolTask = {
      corpus: fields,
      shapeCount: shapes.count,
      shapes: opts.shapeFile === undefined ? { chunks: [...shapes.chunks()] } : { file: opts.shapeFile },
      ...(opts.bitmaps === undefined ? {} : { bitmaps: opts.bitmaps }),
    };
    const started = await Promise.allSettled(Array.from({ length: opts.threads }, () => Lane.start(task)));
    const lanes = started.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    const failed = started.find((s): s is PromiseRejectedResult => s.status === "rejected");
    if (failed !== undefined) {
      await Promise.all(lanes.map((l) => l.close()));
      throw failed.reason;
    }
    return new QueryPool(corpus, lanes);
  }

  run(q: Query, budget: Budget, facts?: ShapeFacts): Promise<QueryResult> {
    return this.#queue(() => this.#runNow(q, budget, facts));
  }

  promote(pattern: ShapePattern, budget: Budget): Promise<ShapeFact> {
    return this.#queue(() => this.#promoteNow(pattern, budget));
  }

  #queue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(job);
    this.#tail = result.catch(() => {});
    return result;
  }

  async #promoteNow(pattern: ShapePattern, budget: Budget): Promise<ShapeFact> {
    const budgetMs = budget.deadline - performance.now();
    const out = newFact(this.#corpus.n, true);
    const ranges = splitRanges(this.#corpus.n, this.#lanes.length);
    const parts = await Promise.allSettled(ranges.map((range, i) => (this.#lanes[i] as Lane).run({ type: "fill", pattern, range, budgetMs, out })));
    let overrun = false;
    for (const p of parts) {
      if (p.status === "rejected") throw p.reason;
      if (p.value.type === "failed") throw new Error(p.value.message);
      if (p.value.type === "budget") overrun = true;
    }
    if (overrun) throw new BudgetExceeded("promote");
    return out;
  }

  async #runNow(q: Query, budget: Budget, facts: ShapeFacts | undefined): Promise<QueryResult> {
    const offset = Math.max(0, q.offset);
    const limit = Math.max(0, q.limit);
    // performance.now() counts from each thread's own start, so a deadline cannot cross threads; the remaining time can.
    const budgetMs = budget.deadline - performance.now();
    const withFacts = facts === undefined ? {} : { facts };
    if (offset + limit > DEEP_PAGE) return this.#runWhole(q, budgetMs, withFacts);
    const query: Query = { ...q, offset: 0, limit: limit === 0 ? 0 : offset + limit };
    const ranges = splitRanges(this.#corpus.n, this.#lanes.length);
    const parts = await Promise.allSettled(
      ranges.map((range, i) => (this.#lanes[i] as Lane).run({ type: "run", query, range, budgetMs, ...withFacts })),
    );
    const done: QueryResult[] = [];
    let overrun = false;
    for (const p of parts) {
      if (p.status === "rejected") throw p.reason;
      if (p.value.type === "failed") throw new Error(p.value.message);
      if (p.value.type === "budget") overrun = true;
      else if (p.value.type === "part") done.push(p.value.result);
    }
    if (overrun) throw new BudgetExceeded(q.id);
    return {
      count: done.reduce((s, r) => s + r.count, 0),
      ids: this.#page(q, done, offset, limit),
      hitHash: combineHitHashes(done.map((r) => r.hitHash)),
    };
  }

  async #runWhole(q: Query, budgetMs: number, withFacts: { facts?: ShapeFacts }): Promise<QueryResult> {
    const part = await (this.#lanes[0] as Lane).run({ type: "run", query: q, range: { start: 0, end: this.#corpus.n }, budgetMs, ...withFacts });
    if (part.type === "failed") throw new Error(part.message);
    if (part.type === "budget") throw new BudgetExceeded(q.id);
    if (part.type !== "part") throw new Error("a query worker answered a query with no result");
    return part.result;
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
