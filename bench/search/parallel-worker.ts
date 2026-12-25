import { parentPort, workerData } from "node:worker_threads";
import { runQuery } from "./columnar.ts";
import { BudgetExceeded } from "./model.ts";
import type { Corpus, ShapeStore } from "./model.ts";
import type { PartReply, PartRequest, PoolTask } from "./parallel.ts";
import { openShapeStore } from "./shape-file.ts";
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
    reply({ type: "part", result: runQuery(corpus, m.query, { deadline: performance.now() + m.budgetMs }, { range: m.range, ...(task.bitmaps === undefined ? {} : { bitmaps: task.bitmaps }) }) });
  } catch (e) {
    reply(e instanceof BudgetExceeded ? { type: "budget", queryId: e.queryId } : { type: "failed", message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
});
reply({ type: "ready" });
