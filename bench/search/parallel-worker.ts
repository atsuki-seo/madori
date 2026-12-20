import { parentPort, workerData } from "node:worker_threads";
import { evaluateInto, runQuery } from "./columnar.ts";
import type { RunOptions } from "./columnar.ts";
import { BudgetExceeded } from "./model.ts";
import type { Corpus, ShapeStore } from "./model.ts";
import type { PartReply, PartRequest, PoolTask } from "./parallel.ts";
import { openShapeStore } from "./shape-file.ts";
import { Ticker } from "./shape.ts";
import { countParts } from "./sorted.ts";
import type { FileShapeStore } from "./shape-file.ts";

if (parentPort === null) throw new Error("parallel-worker must run as a worker thread");
const port = parentPort;
const task = workerData as PoolTask;
const file: FileShapeStore | null = "file" in task.shapes ? openShapeStore(task.shapes.file) : null;
const corpus: Corpus = { ...task.corpus, shapes: file ?? memoryStore(task) };

function memoryStore(t: PoolTask): ShapeStore {
  const chunks = "chunks" in t.shapes ? t.shapes.chunks : [];
  return { count: t.shapeCount, chunks: () => chunks };
}

function reply(m: PartReply): void {
  port.postMessage(m);
}

port.on("message", (m: PartRequest | { type: "close" }) => {
  if (m.type === "close") {
    file?.close();
    port.close();
    return;
  }
  try {
    const deadline = performance.now() + m.budgetMs;
    if (m.type === "count") {
      const perm = task.sorts?.[m.field]?.perm;
      if (perm === undefined || task.bits === undefined) throw new Error(`the pool has no sort index for ${m.field}`);
      reply({ type: "counts", counts: countParts(perm, task.bits, m.parts, new Ticker(m.queryId, deadline)) });
      return;
    }
    const opts: RunOptions = {
      range: m.range,
      hitHash: m.hitHash,
      ...(task.bitmaps === undefined ? {} : { bitmaps: task.bitmaps }),
      ...(task.summaries === undefined ? {} : { summaries: task.summaries }),
    };
    if (m.type === "run") reply({ type: "part", result: runQuery(corpus, m.query, { deadline }, opts) });
    else {
      if (task.bits === undefined) throw new Error("the pool has no match bitset");
      reply({ type: "evaluated", evaluation: evaluateInto(corpus, m.query, { deadline }, opts, task.bits) });
    }
  } catch (e) {
    reply(e instanceof BudgetExceeded ? { type: "budget", queryId: e.queryId } : { type: "failed", message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
});
reply({ type: "ready" });
