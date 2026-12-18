import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runQuery } from "./columnar.ts";
import { runScenario, type HarnessOptions } from "./harness.ts";
import { FEATURES, type Corpus, type Query, type QueryResult } from "./model.ts";
import { attributeQueries, CALIBRATION_IDS, calibrate, SCENARIOS, shapeQueries, type Scenario, type SynthKnobs } from "./scenarios.ts";
import { BLOCK_IDS, buildCorpusParallel, buildCorpusSerial, FEATURE_RATE, synthesize } from "./synth.ts";

const FOREVER = { deadline: Infinity };
const KNOBS: SynthKnobs = { n: 70_000, seed: 7, spacesMean: 8, spacesMax: 30, uniqueShapes: true, poolSize: 0, unknownRate: 0.3, extraDoorRate: 0.15 };
const CAL = calibrate(synthesize({ ...KNOBS, n: CALIBRATION_IDS }, { first: 0, count: CALIBRATION_IDS }));
const queriesFor = (n: number): Query[] => [...attributeQueries(n, CAL), ...shapeQueries(CAL)];

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madori-harness-test-"));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const resultsOf = (c: Corpus, queries: readonly Query[]): QueryResult[] => queries.map((q) => runQuery(c, q, FOREVER));

describe("synthesize", () => {
  it("names only real features in the rate table", () => {
    for (const code of Object.keys(FEATURE_RATE)) expect(FEATURES).toContain(code);
  });

  it("regenerates any range identically, across a block boundary", () => {
    const all = [...synthesize(KNOBS, { first: BLOCK_IDS - 40, count: 90 })];
    expect(all.map((r) => r.id)).toEqual(Array.from({ length: 90 }, (_, i) => BLOCK_IDS - 40 + i));
    const part = [...synthesize(KNOBS, { first: BLOCK_IDS - 10, count: 20 })];
    expect(part).toEqual(all.slice(30, 50));
    expect([...synthesize({ ...KNOBS, n: 1_000_000 }, { first: BLOCK_IDS - 10, count: 20 })]).toEqual(part);
  });

  it("draws different data for another seed", () => {
    expect([...synthesize({ ...KNOBS, seed: 8 }, { first: 0, count: 5 })]).not.toEqual([...synthesize(KNOBS, { first: 0, count: 5 })]);
  });

  it("derives the layout code and area from the shape and draws plausible facts", () => {
    const records = [...synthesize({ ...KNOBS, unknownRate: 0 }, { first: 0, count: 300 })];
    for (const r of records) {
      expect(r.layout).toMatch(/^\d+(R|K|DK|LDK)(\+\d*S)?$/);
      expect(r.floorAreaMm2).toBeGreaterThan(0);
      expect(r.rentYen! % 1000).toBe(0);
      expect(r.floor).toBeGreaterThanOrEqual(1);
      expect(r.walkMin).toBeLessThanOrEqual(30);
      expect(r.shape.kinds[0]).toBe("exterior");
    }
    const unknown = [...synthesize({ ...KNOBS, unknownRate: 0.5 }, { first: 0, count: 2000 })].filter((r) => r.rentYen === null).length;
    expect(unknown).toBeGreaterThan(800);
    expect(unknown).toBeLessThan(1200);
  });
});

describe("corpus builds", () => {
  const queries = queriesFor(KNOBS.n);
  let want: QueryResult[];
  beforeAll(() => {
    want = resultsOf(buildCorpusSerial(KNOBS).corpus, queries);
  });

  it("gives the same query results in a serial and a parallel build", async () => {
    const built = await buildCorpusParallel(KNOBS, { threads: 3, shared: false });
    expect(built.corpus.n).toBe(KNOBS.n);
    expect(resultsOf(built.corpus, queries)).toEqual(want);
    built.close();
  }, 30_000);

  it("gives the same query results with a shared, file-backed parallel build", async () => {
    const built = await buildCorpusParallel(KNOBS, { threads: 2, shared: true, shapeFile: path.join(tmp, "par.shapes") });
    expect(built.corpus.shapeOf.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(built.shapeBytes).toBeGreaterThan(0);
    expect(resultsOf(built.corpus, queries)).toEqual(want);
    built.close();
  }, 30_000);

  it("gives the same query results from a file-backed serial store as from memory", () => {
    const built = buildCorpusSerial(KNOBS, { shapeFile: path.join(tmp, "serial.shapes") });
    expect(resultsOf(built.corpus, queries)).toEqual(want);
    built.close();
  });

  it("draws shapes from a pool in both builds", async () => {
    const pooled: SynthKnobs = { ...KNOBS, n: 20_000, uniqueShapes: false, poolSize: 50 };
    const s = buildCorpusSerial(pooled);
    const p = await buildCorpusParallel(pooled, { threads: 2, shared: false, shapeFile: path.join(tmp, "pool.shapes") });
    expect(p.corpus.shapes.count).toBe(50);
    expect(resultsOf(p.corpus, queriesFor(pooled.n))).toEqual(resultsOf(s.corpus, queriesFor(pooled.n)));
    p.close();
  }, 30_000);
});

describe("scenarios", () => {
  const options = (name: string, extra: Partial<HarnessOptions> = {}): HarnessOptions => ({
    runs: 2,
    warmup: 1,
    threads: 2,
    outDir: path.join(tmp, name),
    keep: false,
    log: () => {},
    ...extra,
  });

  it("runs smoke end to end with the full oracle and no mismatch", async () => {
    const smoke = SCENARIOS.find((s) => s.id === "smoke")!;
    const result = await runScenario(smoke, options("smoke", { ns: [4_000, 8_000], oracle: "full" }));
    expect(result.mismatches).toBe(0);
    const lines = fs.readFileSync(result.jsonlPath, "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThan(30);
    const summary = fs.readFileSync(result.summaryPath, "utf8");
    expect(summary).toContain("## Environment");
    expect(summary).toContain("A1-broad");
    expect(summary).toContain("growth exponent");
    const hits = result.measurements.filter((m) => m.engine === "columnar" && m.step !== "build");
    expect(hits.every((m) => m.budgetExceeded === 0 && m.timesMs.length === 2)).toBe(true);
  }, 60_000);

  it("reports a throughput for every thread count in a concurrency run", async () => {
    const smoke = SCENARIOS.find((s) => s.id === "smoke")!;
    if (smoke.kind !== "query") throw new Error("smoke is a query scenario");
    const scenario: Scenario = {
      kind: "concurrency",
      id: "concurrency-test",
      tier: "smoke",
      data: { ...smoke.data, n: 20_000 },
      threads: [1, 2],
      queries: (n, cal) => attributeQueries(n, cal).slice(0, 3),
      durationMs: 1_000,
      budgetMs: 10_000,
    };
    const result = await runScenario(scenario, options("concurrency"));
    const runs = result.measurements.filter((m) => m.step === "concurrency");
    expect(runs.map((m) => m.threads)).toEqual([1, 2]);
    for (const m of runs) {
      expect(m.count).toBeGreaterThan(0);
      expect(m.mismatches).toBe(0);
      expect(Number(m.notes[0]!.slice("queries/s=".length))).toBeGreaterThan(0);
    }
  }, 60_000);

  it("runs update scenarios through the same report", async () => {
    const scenario: Scenario = { kind: "ingest-docs", id: "ingest-docs-test", tier: "smoke", spaces: [8], docs: 3 };
    const result = await runScenario(scenario, options("updates"));
    expect(result.measurements.length).toBeGreaterThan(0);
    for (const m of result.measurements) expect(Number.isFinite(m.p50Ms)).toBe(true);
    expect(fs.readFileSync(result.summaryPath, "utf8")).toContain("ingest-docs-test");
  });
});
