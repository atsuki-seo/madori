import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOCK, CorpusBuilder, decode, runQuery } from "./columnar.ts";
import type { BuilderOptions } from "./columnar.ts";
import { DIR8, FEATURES, Rng, SPACE_KINDS, WIDE_NODES } from "./model.ts";
import type { Budget, CompactChunk, Corpus, Pred, Query, QueryResult, ShapeChunk, ShapePattern, UnitRecord } from "./model.ts";
import { runOracle } from "./oracle.ts";
import { QueryPool } from "./parallel.ts";
import { adversarialShapeQueries, CALIBRATION_IDS, calibrate, SCENARIOS, shapeQueries } from "./scenarios.ts";
import type { SynthKnobs } from "./scenarios.ts";
import { buildCorpusParallel, synthesize } from "./synth.ts";

const FOREVER: Budget = { deadline: Infinity };
const KINDS = ["exterior", ...SPACE_KINDS.slice(0, 4)];
const FILLER = SPACE_KINDS[10] as string;

function randomShape(rng: Rng): UnitRecord["shape"] {
  const r = rng.float();
  const nodes = r < 0.02 ? rng.int(WIDE_NODES - 2, 600) : r < 0.15 ? rng.int(14, 30) : rng.int(1, 9);
  const wide = nodes >= WIDE_NODES;
  const kinds = ["exterior", ...Array.from({ length: nodes - 1 }, () => (wide && rng.float() < 0.9 ? FILLER : rng.pick(KINDS)))];
  const links: [number, number][] = [];
  const count = wide ? nodes : rng.float() < 0.15 ? nodes * 3 : rng.int(0, nodes * 2);
  for (let i = 0; i < count; i++) {
    const x = rng.float();
    const prior = links[rng.int(0, links.length - 1)];
    if (prior !== undefined && x < 0.2) links.push(rng.float() < 0.5 ? [prior[1], prior[0]] : [prior[0], prior[1]]);
    else if (x < 0.3) {
      const a = rng.int(0, nodes - 1);
      links.push([a, a]);
    } else if (x < 0.45) links.push([0, rng.int(0, nodes - 1)]);
    else links.push([rng.int(0, nodes - 1), rng.int(0, nodes - 1)]);
  }
  if (nodes > 300) for (let b = 1; b < nodes; b++) links.push([1, b]);
  return { kinds, links };
}

const maybe = <T>(rng: Rng, make: () => T): T | null => (rng.float() < 0.3 ? null : make());

function randomRecords(n: number, seed: number): UnitRecord[] {
  const rng = new Rng(seed);
  return Array.from({ length: n }, (_, id) => ({
    id,
    layout: maybe(rng, () => rng.pick(["1K", "1LDK", "2LDK"])),
    habitable: rng.int(0, 4),
    floorAreaMm2: rng.int(10, 120) * 1_000_000,
    dir8: maybe(rng, () => rng.pick(DIR8)),
    corner: maybe(rng, () => rng.float() < 0.5),
    topFloor: maybe(rng, () => rng.float() < 0.2),
    floor: maybe(rng, () => rng.int(-2, 30)),
    rentYen: maybe(rng, () => rng.int(30, 400) * 1000),
    walkMin: maybe(rng, () => rng.int(0, 30)),
    features: FEATURES.filter(() => rng.float() < 0.15),
    shape: randomShape(rng),
  }));
}

const randomKinds = (rng: Rng): string[] => Array.from({ length: rng.int(1, 3) }, () => rng.pick(KINDS));

function randomPattern(rng: Rng): ShapePattern {
  switch (rng.int(0, 3)) {
    case 0:
      return { kind: "noLink", from: randomKinds(rng), to: randomKinds(rng) };
    case 1:
      return { kind: "reachAvoiding", targets: randomKinds(rng), avoid: randomKinds(rng) };
    case 2:
      return { kind: "cycle" };
    default:
      return { kind: "clique", of: rng.pick(KINDS), size: rng.int(1, 4) };
  }
}

function randomLeaf(rng: Rng, patterns: readonly ShapePattern[]): Pred {
  switch (rng.int(0, 5)) {
    case 0:
      return { op: "known", field: rng.pick(["floor", "corner", "layout"] as const) };
    case 1:
      return { op: "is", field: "corner", value: rng.float() < 0.5 };
    case 2:
      return { op: "range", field: "rentYen", max: rng.int(30, 400) * 1000 };
    default:
      return { op: "shape", pattern: rng.pick(patterns) };
  }
}

function randomPred(rng: Rng, depth: number, patterns: readonly ShapePattern[]): Pred {
  if (depth === 0 || rng.float() < 0.3) return randomLeaf(rng, patterns);
  switch (rng.int(0, 2)) {
    case 0:
      return { op: "not", of: randomPred(rng, depth - 1, patterns) };
    case 1:
      return { op: "or", of: Array.from({ length: rng.int(1, 3) }, () => randomPred(rng, depth - 1, patterns)) };
    default:
      return { op: "and", of: Array.from({ length: rng.int(1, 3) }, () => randomPred(rng, depth - 1, patterns)) };
  }
}

function shapeQueriesOf(n: number, seed: number): Query[] {
  const rng = new Rng(seed);
  return Array.from({ length: n }, (_, i) => ({ id: `s${i}`, where: { op: "shape", pattern: randomPattern(rng) }, offset: 0, limit: 20 }));
}

function mixedQueriesOf(n: number, seed: number, patterns: readonly ShapePattern[], rows: number): Query[] {
  const rng = new Rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const q: Query = { id: `m${i}`, where: randomPred(rng, 3, patterns), offset: rng.float() < 0.2 ? rng.int(0, rows) : 0, limit: 30 };
    const dir = rng.float() < 0.5 ? "asc" : "desc";
    return rng.float() < 0.5 ? { ...q, orderBy: { field: "rentYen", dir } } : q;
  });
}

function build(records: readonly UnitRecord[], opts: BuilderOptions): Corpus {
  const b = new CorpusBuilder(opts);
  for (const r of records) b.append(r);
  return b.finish();
}

const compactChunks = (c: Corpus): CompactChunk[] =>
  [...c.shapes.chunks()].map((ch: ShapeChunk) => {
    if (ch.form !== "compact") throw new Error(`expected a compact chunk, got ${ch.form}`);
    return ch;
  });

const resultsOf = (c: Corpus, qs: readonly Query[]): QueryResult[] => qs.map((q) => runQuery(c, q, FOREVER));

const N = 3000;
let records: UnitRecord[];
let queries: Query[];
let want: QueryResult[];

beforeAll(() => {
  records = randomRecords(N, 777);
  queries = shapeQueriesOf(300, 12);
  want = queries.map((q) => runOracle(records, q, FOREVER));
}, 60_000);

describe("the compact shape store", () => {
  it("holds shapes of 256 nodes or more in the wide area and the rest in u8", () => {
    const chunks = compactChunks(build(records, { form: "compact", shapesPerChunk: 500 }));
    let wide = 0;
    let narrow = 0;
    for (const ch of chunks) {
      expect(ch.adj).toBeInstanceOf(Uint8Array);
      expect(ch.degree).toBeInstanceOf(Uint8Array);
      for (let local = 0; local < ch.count; local++) {
        const m = (ch.nodeOff[local + 1] as number) - (ch.nodeOff[local] as number);
        if (m >= WIDE_NODES) wide++;
        else narrow++;
      }
    }
    expect(wide).toBeGreaterThan(20);
    expect(narrow).toBeGreaterThan(2000);
    expect(chunks.reduce((s, ch) => s + ch.wide.length, 0)).toBeGreaterThan(0);
  });

  it("generates queries with matches and misses", () => {
    expect(want.filter((w) => w.count > 0 && w.count < N).length).toBeGreaterThan(150);
  });

  const configs: [string, BuilderOptions][] = [
    ["several chunks", { form: "compact", shapesPerChunk: 700 }],
    ["one chunk", { form: "compact" }],
    ["shared and deduplicated", { form: "compact", shared: true, dedupeShapes: true, shapesPerChunk: 400 }],
  ];
  for (const [name, opts] of configs) {
    it(`equals the oracle and the adjacency store, ${name}`, () => {
      expect(resultsOf(build(records, { ...opts, form: "adjacency" }), queries)).toEqual(want);
      expect(resultsOf(build(records, opts), queries)).toEqual(want);
    });
  }

  it("keeps no links to decode", () => {
    expect(() => decode(build(records.slice(0, 10), { form: "compact" }), 3)).toThrow(/no links/);
  });

  it("rejects a shape with more than 65535 nodes", () => {
    const b = new CorpusBuilder({ form: "compact" });
    const kinds = ["exterior", ...Array.from({ length: 65535 }, () => "western")];
    expect(() => b.append({ ...records[0]!, id: 0, shape: { kinds, links: [] } })).toThrow(/65535/);
  });
});

describe("the compact store on adversarial synthetic data", () => {
  const adversarial = SCENARIOS.find((s) => s.id === "adversarial-query");
  if (adversarial === undefined || adversarial.kind !== "query") throw new Error("adversarial-query is missing");
  const knobs: SynthKnobs = { ...adversarial.data, n: 800, spacesMean: 200 };
  const cal = calibrate(synthesize({ ...knobs, n: CALIBRATION_IDS }, { first: 0, count: CALIBRATION_IDS }));
  const all = [...shapeQueries(cal), ...adversarialShapeQueries()];

  it("has shapes of 256 nodes or more and gives the adjacency store's results", async () => {
    const adj = await buildCorpusParallel(knobs, { threads: 2, shared: true, form: "adjacency" });
    const compact = await buildCorpusParallel(knobs, { threads: 2, shared: true, form: "compact" });
    const wide = compactChunks(compact.corpus).reduce((s, ch) => s + ch.wide.length, 0);
    expect(wide).toBeGreaterThan(0);
    const expected = resultsOf(adj.corpus, all);
    expect(expected.some((r) => r.count > 0)).toBe(true);
    expect(resultsOf(compact.corpus, all)).toEqual(expected);
    const rs = [...synthesize(knobs)];
    for (const q of all.filter((x) => !x.id.startsWith("S5"))) expect(runOracle(rs, q, FOREVER), q.id).toEqual(expected[all.indexOf(q)]);
  }, 120_000);
});

const BIG = 2 * BLOCK + 777;
let bigRecords: UnitRecord[];
let big: Corpus;
let patterns: ShapePattern[];
let mixed: Query[];
let mixedWant: QueryResult[];
let pool: QueryPool;

beforeAll(async () => {
  const distinct = randomRecords(5000, 4242);
  bigRecords = Array.from({ length: BIG }, (_, id) => ({ ...(distinct[(id * 7919) % distinct.length] as UnitRecord), id }));
  big = build(bigRecords, { form: "compact", shared: true, dedupeShapes: true, shapesPerChunk: 1500 });
  const rng = new Rng(5);
  patterns = Array.from({ length: 6 }, () => randomPattern(rng));
  mixed = mixedQueriesOf(120, 6, patterns, BIG);
  mixedWant = resultsOf(big, mixed);
  pool = await QueryPool.create(big, { threads: 3 });
}, 120_000);

afterAll(() => pool?.close());

describe("the compact store in the query pool", () => {
  it("lives on shared memory", () => {
    for (const ch of compactChunks(big)) {
      for (const a of [ch.nodeOff, ch.nodeKind, ch.degree, ch.adjStart, ch.adj, ch.wide, ch.pairBloom]) expect(a.buffer).toBeInstanceOf(SharedArrayBuffer);
    }
  });

  it("gives runQuery's results", async () => {
    for (const [i, q] of mixed.entries()) expect(await pool.run(q, FOREVER), q.id).toEqual(mixedWant[i]);
  }, 60_000);
});
