import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CorpusBuilder, runQuery } from "./columnar.ts";
import type { BuilderOptions } from "./columnar.ts";
import { Rng, SPACE_KINDS } from "./model.ts";
import type { Budget, Corpus, LinkChunk, Query, QueryResult, ShapeChunk, ShapePattern, UnitRecord } from "./model.ts";
import { runOracle } from "./oracle.ts";
import { shapeQueries, CALIBRATION_IDS, calibrate } from "./scenarios.ts";
import type { SynthKnobs } from "./scenarios.ts";
import { openShapeStore, writeShapeStore } from "./shape-file.ts";
import { buildCorpusParallel, buildCorpusSerial, synthesize } from "./synth.ts";

const FOREVER: Budget = { deadline: Infinity };
const KINDS = ["exterior", ...SPACE_KINDS.slice(0, 4)];

function randomShape(rng: Rng): UnitRecord["shape"] {
  const nodes = rng.float() < 0.15 ? rng.int(14, 30) : rng.int(1, 9);
  const kinds = ["exterior", ...Array.from({ length: nodes - 1 }, () => rng.pick(KINDS))];
  const links: [number, number][] = [];
  const dense = rng.float() < 0.15;
  const count = dense ? nodes * 3 : rng.int(0, nodes * 2);
  for (let i = 0; i < count; i++) {
    const r = rng.float();
    const prior = links[rng.int(0, links.length - 1)];
    if (prior !== undefined && r < 0.2) links.push(rng.float() < 0.5 ? [prior[1], prior[0]] : [prior[0], prior[1]]);
    else if (r < 0.3) {
      const a = rng.int(0, nodes - 1);
      links.push([a, a]);
    } else if (r < 0.45) links.push([0, rng.int(0, nodes - 1)]);
    else links.push([rng.int(0, nodes - 1), rng.int(0, nodes - 1)]);
  }
  return { kinds, links };
}

function randomKinds(rng: Rng): string[] {
  return Array.from({ length: rng.int(1, 3) }, () => rng.pick(KINDS));
}

function randomPattern(rng: Rng): ShapePattern {
  switch (rng.int(0, 3)) {
    case 0:
      return { kind: "noLink", from: randomKinds(rng), to: randomKinds(rng) };
    case 1:
      return { kind: "reachAvoiding", targets: randomKinds(rng), avoid: randomKinds(rng) };
    case 2:
      return { kind: "cycle" };
    default:
      return { kind: "clique", of: rng.pick(KINDS), size: rng.int(1, 5) };
  }
}

function recordsOf(n: number, seed: number): UnitRecord[] {
  const rng = new Rng(seed);
  return Array.from({ length: n }, (_, id) => ({
    id,
    layout: null,
    habitable: 0,
    floorAreaMm2: 0,
    dir8: null,
    corner: null,
    topFloor: null,
    floor: null,
    rentYen: null,
    walkMin: null,
    features: [],
    shape: randomShape(rng),
  }));
}

function queriesOf(n: number, seed: number): Query[] {
  const rng = new Rng(seed);
  return Array.from({ length: n }, (_, i) => ({ id: `s${i}`, where: { op: "shape", pattern: randomPattern(rng) }, offset: 0, limit: 20 }));
}

function resultsOf(corpus: Corpus, queries: readonly Query[]): QueryResult[] {
  return queries.map((q) => runQuery(corpus, q, FOREVER));
}

function build(records: readonly UnitRecord[], opts: BuilderOptions): Corpus {
  const b = new CorpusBuilder(opts);
  for (const r of records) b.append(r);
  return b.finish();
}

function linkChunk(chunk: ShapeChunk): LinkChunk {
  if (chunk.form !== "links") throw new Error(`expected a link chunk, got ${chunk.form}`);
  return chunk;
}

function neighbours(chunk: LinkChunk, node: number): number[] {
  return Array.from((chunk.adj as Uint16Array).subarray(chunk.adjOff![node] as number, chunk.adjOff![node + 1] as number));
}

const N = 3000;
let tmp: string;
let records: UnitRecord[];
let queries: Query[];
let want: QueryResult[];

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madori-adjacency-"));
  records = recordsOf(N, 4242);
  queries = queriesOf(300, 99);
  want = queries.map((q) => runOracle(records, q, FOREVER));
}, 60_000);

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("adjacency tables", () => {
  it("hold the sorted distinct neighbours of every node, self-links once", () => {
    const corpus = build(records, { form: "adjacency", shapesPerChunk: 500 });
    let shape = 0;
    for (const chunk of [...corpus.shapes.chunks()].map(linkChunk)) {
      expect(chunk.adjOff).toBeDefined();
      for (let local = 0; local < chunk.count; local++, shape++) {
        const n0 = chunk.nodeOff[local] as number;
        const m = (chunk.nodeOff[local + 1] as number) - n0;
        const rec = records[shape]!.shape;
        for (let i = 0; i < m; i++) {
          const expected = new Set<number>();
          for (const [a, b] of rec.links) {
            if (a === i) expected.add(b);
            if (b === i) expected.add(a);
          }
          expect(neighbours(chunk, n0 + i)).toEqual([...expected].sort((x, y) => x - y));
        }
      }
    }
    expect(shape).toBe(N);
  });

  it("are absent unless asked for", () => {
    for (const chunk of [...build(records.slice(0, 50), {}).shapes.chunks()].map(linkChunk)) {
      expect(chunk.adjOff).toBeUndefined();
      expect(chunk.adj).toBeUndefined();
    }
  });
});

describe("shape patterns with adjacency equal the oracle and the plain engine", () => {
  it("generates queries with matches and misses", () => {
    const partial = want.filter((w) => w.count > 0 && w.count < N).length;
    expect(partial).toBeGreaterThan(150);
  });

  const configs: [string, BuilderOptions][] = [
    ["in memory", { form: "adjacency", shapesPerChunk: 700 }],
    ["in memory, one chunk", { form: "adjacency" }],
    ["in memory, shared and deduplicated", { form: "adjacency", shared: true, dedupeShapes: true, shapesPerChunk: 400 }],
  ];
  for (const [name, opts] of configs) {
    it(name, () => {
      const plain = resultsOf(build(records, { ...opts, form: "links" }), queries);
      expect(plain).toEqual(want);
      expect(resultsOf(build(records, opts), queries)).toEqual(want);
    });
  }

  it("file-backed", () => {
    const corpus = build(records, { form: "adjacency", shapesPerChunk: 700 });
    const file = path.join(tmp, "adj.shapes");
    writeShapeStore(corpus.shapes, file);
    const store = openShapeStore(file);
    try {
      const first = linkChunk([...store.chunks()][0]!);
      expect(first.adjOff).toBeDefined();
      expect(resultsOf({ ...corpus, shapes: store }, queries)).toEqual(want);
    } finally {
      store.close();
    }
  });

  it("file store streams the adjacency it was given", () => {
    const corpus = build(records.slice(0, 1500), { form: "adjacency", shapesPerChunk: 400 });
    const file = path.join(tmp, "stream.shapes");
    writeShapeStore(corpus.shapes, file);
    const store = openShapeStore(file);
    try {
      const given = [...corpus.shapes.chunks()].map(linkChunk);
      let i = 0;
      for (const streamed of store.chunks()) {
        const chunk = linkChunk(streamed);
        const g = given[i++]!;
        expect(Array.from(chunk.adjOff!)).toEqual(Array.from(g.adjOff!));
        expect(Array.from(chunk.adj!)).toEqual(Array.from(g.adj!));
      }
      expect(i).toBe(given.length);
    } finally {
      store.close();
    }
  });

  it("a file without adjacency still reads", () => {
    const corpus = build(records, { shapesPerChunk: 700 });
    const file = path.join(tmp, "plain.shapes");
    writeShapeStore(corpus.shapes, file);
    const store = openShapeStore(file);
    try {
      expect(linkChunk([...store.chunks()][0]!).adj).toBeUndefined();
      expect(resultsOf({ ...corpus, shapes: store }, queries)).toEqual(want);
    } finally {
      store.close();
    }
  });
});

describe("synthetic builds with adjacency", () => {
  const knobs: SynthKnobs = { n: 70_000, seed: 11, spacesMean: 8, spacesMax: 30, uniqueShapes: true, poolSize: 0, unknownRate: 0.3, extraDoorRate: 0.15 };
  const cal = calibrate(synthesize({ ...knobs, n: CALIBRATION_IDS }, { first: 0, count: CALIBRATION_IDS }));
  const shapeOnly = shapeQueries(cal);
  const extra = queriesOf(40, 5);
  let expected: QueryResult[];
  let all: Query[];

  beforeAll(() => {
    all = [...shapeOnly, ...extra];
    const rs = [...synthesize(knobs)];
    expected = all.map((q) => runOracle(rs, q, FOREVER));
  }, 60_000);

  it("serial, in memory", () => {
    const built = buildCorpusSerial(knobs, { form: "adjacency" });
    expect(resultsOf(built.corpus, all)).toEqual(expected);
    expect(resultsOf(buildCorpusSerial(knobs).corpus, all)).toEqual(expected);
  });

  it("serial, file-backed", () => {
    const built = buildCorpusSerial(knobs, { form: "adjacency", shapeFile: path.join(tmp, "serial.shapes") });
    expect(resultsOf(built.corpus, all)).toEqual(expected);
    built.close();
  });

  it("parallel, in memory", async () => {
    const built = await buildCorpusParallel(knobs, { threads: 2, shared: false, form: "adjacency" });
    expect(resultsOf(built.corpus, all)).toEqual(expected);
    built.close();
  }, 30_000);

  it("parallel, shared and file-backed", async () => {
    const built = await buildCorpusParallel(knobs, { threads: 2, shared: true, form: "adjacency", shapeFile: path.join(tmp, "par.shapes") });
    expect(resultsOf(built.corpus, all)).toEqual(expected);
    built.close();
  }, 30_000);

  it("parallel with a shape pool", async () => {
    const pooled: SynthKnobs = { ...knobs, n: 20_000, uniqueShapes: false, poolSize: 50 };
    const plain = buildCorpusSerial(pooled);
    const built = await buildCorpusParallel(pooled, { threads: 2, shared: false, form: "adjacency" });
    expect(resultsOf(built.corpus, all)).toEqual(resultsOf(plain.corpus, all));
    built.close();
  }, 30_000);
});
