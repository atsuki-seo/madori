import { parentPort, workerData } from "node:worker_threads";
import { runQuery } from "./columnar.ts";
import { BudgetExceeded, type Corpus, type Query, type ShapeChunk } from "./model.ts";
import { runSynthTask, type SynthTask } from "./synth.ts";

export interface ConcurrencyTask {
  readonly task: "queries";
  readonly corpus: Omit<Corpus, "shapes">;
  readonly shapeCount: number;
  readonly chunks: readonly ShapeChunk[];
  readonly queries: readonly Query[];
  readonly expected: readonly ({ readonly count: number; readonly hitHash: string | undefined } | null)[];
  readonly budgetMs: number;
  readonly index: number;
}

export interface ConcurrencyDone {
  readonly type: "done";
  readonly latenciesMs: Float64Array;
  readonly overruns: number;
  readonly mismatches: number;
  readonly elapsedMs: number;
}

function runQueries(task: ConcurrencyTask, port: NonNullable<typeof parentPort>): void {
  const corpus: Corpus = { ...task.corpus, shapes: { count: task.shapeCount, chunks: () => task.chunks } };
  port.postMessage({ type: "ready" });
  port.once("message", (m: { type: "go"; endAt: number }) => {
    const latencies: number[] = [];
    let overruns = 0;
    let mismatches = 0;
    const start = performance.now();
    for (let i = task.index; Date.now() < m.endAt; i++) {
      const at = i % task.queries.length;
      const q = task.queries[at] as Query;
      const t0 = performance.now();
      try {
        const r = runQuery(corpus, q, { deadline: t0 + task.budgetMs });
        const want = task.expected[at];
        if (want !== null && want !== undefined && (r.count !== want.count || r.hitHash !== want.hitHash)) mismatches++;
      } catch (e) {
        if (!(e instanceof BudgetExceeded)) throw e;
        overruns++;
      }
      latencies.push(performance.now() - t0);
    }
    const done: ConcurrencyDone = { type: "done", latenciesMs: Float64Array.from(latencies), overruns, mismatches, elapsedMs: performance.now() - start };
    port.postMessage(done);
  });
}

if (parentPort === null) throw new Error("harness-worker must run as a worker thread");
const port = parentPort;
const task = workerData as SynthTask | ConcurrencyTask;
if (task.task === "synth") runSynthTask(task, (m, transfer) => port.postMessage(m, transfer));
else runQueries(task, port);
