import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOCK, CorpusBuilder, runQuery } from "./columnar.ts";
import { BudgetExceeded, DIR8, FEATURES, HitHasher, Rng, SPACE_KINDS } from "./model.ts";
import type { Budget, Corpus, NullableField, NumField, Pred, Query, ShapePattern, UnitRecord } from "./model.ts";
import { runOracle } from "./oracle.ts";
import { buildBitmaps } from "./bitmaps.ts";
import { DEEP_PAGE, QueryPool } from "./parallel.ts";
import { openShapeStore, writeShapeStore } from "./shape-file.ts";
import { buildSortIndexes } from "./sorted.ts";
import { buildBlockSummaries } from "./summaries.ts";

const FOREVER: Budget = { deadline: Infinity };
const LAYOUTS = ["1R", "1K", "1DK", "1LDK", "2LDK", "3LDK"];
const KINDS = SPACE_KINDS.slice(0, 5);
const NULLABLE: readonly NullableField[] = ["layout", "dir8", "corner", "topFloor", "floor", "rentYen", "walkMin"];
const NUMERIC: readonly NumField[] = ["habitable", "floorAreaMm2", "floor", "rentYen", "walkMin"];

function maybeNull<T>(rng: Rng, make: () => T): T | null {
  return rng.float() < 0.3 ? null : make();
}

function randomShape(rng: Rng, spaces: number, linkCount: number, kinds: readonly string[] = KINDS): UnitRecord["shape"] {
  const nodeKinds = ["exterior", ...Array.from({ length: spaces }, () => rng.pick(kinds))];
  const links: [number, number][] = [];
  for (let i = 0; i < linkCount; i++) {
    const prior = links[rng.int(0, links.length - 1)];
    if (prior !== undefined && rng.float() < 0.2) {
      links.push(rng.float() < 0.5 ? [prior[1], prior[0]] : [prior[0], prior[1]]);
      continue;
    }
    const a = rng.int(0, spaces);
    let b = rng.int(0, spaces);
    if (b === a) b = (a + 1) % (spaces + 1);
    if (a !== b) links.push([a, b]);
  }
  return { kinds: nodeKinds, links };
}

function denseShape(rng: Rng): UnitRecord["shape"] {
  const spaces = 30;
  const links: [number, number][] = [[0, 1]];
  for (let a = 1; a <= spaces; a++) {
    for (let b = a + 1; b <= spaces; b++) if (rng.float() < 0.6) links.push([a, b]);
  }
  return { kinds: ["exterior", ...Array.from({ length: spaces }, () => "western")], links };
}

function randomRecords(n: number, seed: number): UnitRecord[] {
  const rng = new Rng(seed);
  const pool = Array.from({ length: 80 }, () => {
    const spaces = rng.float() < 0.05 ? rng.int(13, 30) : rng.int(1, 8);
    return randomShape(rng, spaces, rng.int(0, spaces * 2));
  });
  return Array.from({ length: n }, (_, id) => {
    let shape: UnitRecord["shape"];
    if (id % 1000 === 7) shape = denseShape(rng);
    else if (rng.float() < 0.3) shape = rng.pick(pool);
    else {
      const spaces = rng.float() < 0.02 ? rng.int(9, 30) : rng.int(1, 10);
      shape = randomShape(rng, spaces, rng.int(0, spaces + 4));
    }
    return {
      id,
      layout: maybeNull(rng, () => rng.pick(LAYOUTS)),
      habitable: rng.int(0, 6),
      floorAreaMm2: rng.int(10, 120) * 1_000_000,
      dir8: maybeNull(rng, () => rng.pick(DIR8)),
      corner: maybeNull(rng, () => rng.float() < 0.5),
      topFloor: maybeNull(rng, () => rng.float() < 0.2),
      floor: maybeNull(rng, () => rng.int(-2, 30)),
      rentYen: maybeNull(rng, () => rng.int(30, 400) * 1000),
      walkMin: maybeNull(rng, () => rng.int(0, 30)),
      features: FEATURES.filter(() => rng.float() < 0.15),
      shape,
    };
  });
}

function randomKinds(rng: Rng, max: number): string[] {
  return Array.from({ length: rng.int(1, max) }, () => (rng.float() < 0.15 ? "exterior" : rng.pick(KINDS)));
}

function randomPattern(rng: Rng): ShapePattern {
  switch (rng.int(0, 3)) {
    case 0:
      return { kind: "noLink", from: randomKinds(rng, 2), to: randomKinds(rng, 2) };
    case 1:
      return { kind: "reachAvoiding", targets: randomKinds(rng, 2), avoid: randomKinds(rng, 2) };
    case 2:
      return { kind: "cycle" };
    default:
      return { kind: "clique", of: rng.pick(KINDS), size: rng.int(1, 4) };
  }
}

function randomNumBound(rng: Rng, field: NumField): number {
  switch (field) {
    case "habitable":
      return rng.int(0, 6);
    case "floorAreaMm2":
      return rng.int(10, 120) * 1_000_000;
    case "floor":
      return rng.int(-2, 30);
    case "rentYen":
      return rng.int(30, 400) * 1000;
    case "walkMin":
      return rng.int(0, 30);
  }
}

function randomLeaf(rng: Rng): Pred {
  switch (rng.int(0, 7)) {
    case 0:
      return { op: "known", field: rng.pick(NULLABLE) };
    case 1:
      return { op: "in", field: "layout", values: Array.from({ length: rng.int(0, 3) }, () => rng.pick(LAYOUTS)) };
    case 2:
      return { op: "in", field: "dir8", values: Array.from({ length: rng.int(1, 4) }, () => rng.pick(DIR8)) };
    case 3: {
      const field = rng.pick(NUMERIC);
      const a = randomNumBound(rng, field);
      const b = randomNumBound(rng, field);
      const r = rng.float();
      if (r < 0.2) return { op: "range", field, min: a };
      if (r < 0.4) return { op: "range", field, max: a };
      if (r < 0.45) return { op: "range", field };
      return { op: "range", field, min: Math.min(a, b), max: Math.max(a, b) };
    }
    case 4:
      return { op: "is", field: rng.pick(["corner", "topFloor"] as const), value: rng.float() < 0.5 };
    case 5: {
      const values = Array.from({ length: rng.int(0, 2) }, () => rng.pick(FEATURES));
      if (rng.float() < 0.05) values.push("no_such_feature");
      return { op: rng.pick(["hasAll", "hasAny"] as const), values };
    }
    default:
      return { op: "shape", pattern: randomPattern(rng) };
  }
}

function randomPred(rng: Rng, depth: number): Pred {
  if (depth === 0 || rng.float() < 0.25) return randomLeaf(rng);
  switch (rng.int(0, 3)) {
    case 0:
      return { op: "not", of: randomPred(rng, depth - 1) };
    case 1:
      return { op: "or", of: Array.from({ length: rng.int(0, 3) }, () => randomPred(rng, depth - 1)) };
    default:
      return { op: "and", of: Array.from({ length: rng.int(0, 4) }, () => randomPred(rng, depth - 1)) };
  }
}

const SORTS = NUMERIC.flatMap((field) => (["asc", "desc"] as const).map((dir) => ({ field, dir })));

function randomQuery(rng: Rng, i: number, n: number): Query {
  const orderBy = i < SORTS.length * 2 ? SORTS[i % SORTS.length] : rng.float() < 0.6 ? rng.pick(SORTS) : undefined;
  const r = rng.float();
  const offset = r < 0.3 ? 0 : r < 0.6 ? rng.int(0, 60) : r < 0.8 ? rng.int(0, 20000) : r < 0.9 ? rng.int(0, n) : n + rng.int(0, 100);
  const limit = rng.float() < 0.1 ? 0 : rng.float() < 0.15 ? 9000 : rng.int(1, 50);
  const base = { id: `q${i}`, where: randomPred(rng, 4), offset, limit };
  return orderBy === undefined ? base : { ...base, orderBy };
}

function build(records: readonly UnitRecord[], opts: { dedupeShapes?: boolean; shapesPerChunk?: number }): Corpus {
  const b = new CorpusBuilder({ shared: true, ...opts });
  for (const r of records) b.append(r);
  return b.finish();
}

const SMALL = 4000;
const BIG = 3 * BLOCK + 4321;
const BIG_QUERIES = 250;

let tmp: string;
let smallRecords: UnitRecord[];
let bigRecords: UnitRecord[];
let small: Corpus;
let big: Corpus;
let smallQueries: Query[];
let bigQueries: Query[];
let smallExpected: ReturnType<typeof runQuery>[];
let bigExpected: ReturnType<typeof runQuery>[];

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madori-parallel-"));
  smallRecords = randomRecords(SMALL, 31337);
  const pool = randomRecords(20000, 4242);
  bigRecords = Array.from({ length: BIG }, (_, id) => ({ ...(pool[id % pool.length] as UnitRecord), id }));
  small = build(smallRecords, { shapesPerChunk: 900 });
  big = build(bigRecords, { dedupeShapes: true, shapesPerChunk: 20000 });
  const rng = new Rng(99);
  smallQueries = Array.from({ length: 300 }, (_, i) => randomQuery(rng, i, SMALL));
  bigQueries = Array.from({ length: BIG_QUERIES }, (_, i) => randomQuery(rng, i, BIG));
  smallExpected = smallQueries.map((q) => runQuery(small, q, FOREVER));
  bigExpected = bigQueries.map((q) => runQuery(big, q, FOREVER));
}, 120_000);

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function expectPoolMatches(pool: QueryPool, queries: readonly Query[], expected: readonly ReturnType<typeof runQuery>[]): Promise<void> {
  for (const [i, q] of queries.entries()) expect(await pool.run(q, FOREVER), q.id).toEqual(expected[i]);
}

describe("generated workload", () => {
  it("spans several blocks and is selective enough to mean something", () => {
    expect(BIG % BLOCK).not.toBe(0);
    expect(Math.ceil(BIG / BLOCK)).toBeGreaterThan(3);
    const partial = bigExpected.filter((e) => e.count > 0 && e.count < BIG).length;
    expect(partial).toBeGreaterThan(40);
    expect(bigExpected.some((e) => e.ids.length === 0 && e.count > 0)).toBe(true);
    expect(bigExpected.some((e) => e.ids.length > 50)).toBe(true);
  });
});

describe("QueryPool equals runQuery", () => {
  for (const threads of [1, 3, 4]) {
    it(`${threads} threads over several blocks`, async () => {
      const pool = await QueryPool.create(big, { threads });
      try {
        await expectPoolMatches(pool, bigQueries, bigExpected);
      } finally {
        await pool.close();
      }
    });
  }

  it("4 threads with value bitmaps shared with the workers", async () => {
    const pool = await QueryPool.create(big, { threads: 4, bitmaps: buildBitmaps(big, { shared: true }) });
    try {
      await expectPoolMatches(pool, bigQueries, bigExpected);
    } finally {
      await pool.close();
    }
  });

  it("pages deeper than DEEP_PAGE, run on one worker over every row", async () => {
    const deep: Query[] = [
      { id: "deep-asc", where: { op: "and", of: [] }, orderBy: { field: "rentYen", dir: "asc" }, offset: DEEP_PAGE + 1_000, limit: 25 },
      { id: "deep-desc", where: { op: "not", of: { op: "is", field: "corner", value: true } }, orderBy: { field: "floorAreaMm2", dir: "desc" }, offset: 40_000, limit: DEEP_PAGE },
      { id: "deep-none", where: { op: "range", field: "walkMin", max: 20 }, offset: BIG - 10, limit: 100 },
    ];
    const pool = await QueryPool.create(big, { threads: 4 });
    try {
      await expectPoolMatches(pool, deep, deep.map((q) => runQuery(big, q, FOREVER)));
    } finally {
      await pool.close();
    }
  });

  it("3 threads over a corpus smaller than one block", async () => {
    const pool = await QueryPool.create(small, { threads: 3 });
    try {
      await expectPoolMatches(pool, smallQueries, smallExpected);
    } finally {
      await pool.close();
    }
  });

  it("a file-backed shape store, reopened in each worker", async () => {
    const file = path.join(tmp, "big.shapes");
    writeShapeStore(big.shapes, file);
    const store = openShapeStore(file);
    const pool = await QueryPool.create({ ...big, shapes: store }, { threads: 4, shapeFile: file });
    try {
      await expectPoolMatches(pool, bigQueries.slice(0, 60), bigExpected.slice(0, 60));
    } finally {
      await pool.close();
      store.close();
    }
  });

  it("answers queries issued at the same time", async () => {
    const pool = await QueryPool.create(big, { threads: 3 });
    try {
      const got = await Promise.all(bigQueries.slice(0, 20).map((q) => pool.run(q, FOREVER)));
      expect(got).toEqual(bigExpected.slice(0, 20));
    } finally {
      await pool.close();
    }
  });

  it("rejects with BudgetExceeded when the deadline has passed, then keeps working", async () => {
    const pool = await QueryPool.create(big, { threads: 3 });
    try {
      const q = bigQueries[0] as Query;
      await expect(pool.run(q, { deadline: performance.now() - 1 })).rejects.toBeInstanceOf(BudgetExceeded);
      await expect(pool.run(q, { deadline: performance.now() - 1 })).rejects.toMatchObject({ queryId: q.id });
      expect(await pool.run(q, FOREVER)).toEqual(bigExpected[0]);
    } finally {
      await pool.close();
    }
  });

  it("refuses a corpus that is not on shared memory", async () => {
    const plain = new CorpusBuilder();
    for (const r of smallRecords.slice(0, 10)) plain.append(r);
    await expect(QueryPool.create(plain.finish(), { threads: 2 })).rejects.toThrow(/shared/);
  });
});

describe("runQuery with a range equals the oracle filtered to the range", () => {
  const RANGES = [
    { start: 0, end: BLOCK },
    { start: BLOCK, end: 2 * BLOCK },
    { start: 2 * BLOCK, end: BIG },
    { start: BLOCK, end: BIG },
    { start: 0, end: BLOCK + 1234 },
    { start: 3 * BLOCK, end: 4 * BLOCK },
    { start: 2 * BLOCK, end: 2 * BLOCK },
    { start: 5 * BLOCK, end: 6 * BLOCK },
  ];

  it("for every range, sort and page", () => {
    const rng = new Rng(5);
    const queries = Array.from({ length: 24 }, (_, i) => randomQuery(rng, i, BIG));
    for (const q of queries) {
      const all = runOracle(bigRecords, { ...q, offset: 0, limit: BIG }, FOREVER).ids;
      for (const { start, end } of RANGES) {
        const ids = all.filter((id) => id >= start && id < end);
        const hasher = new HitHasher();
        for (const id of ids) hasher.add(id);
        const got = runQuery(big, q, FOREVER, { range: { start, end } });
        expect({ count: got.count, hitHash: got.hitHash, ids: got.ids }, `${q.id} ${start}-${end}`).toEqual({
          count: ids.length,
          hitHash: hasher.digest(),
          ids: ids.slice(Math.max(0, q.offset), Math.max(0, q.offset) + Math.max(0, q.limit)),
        });
      }
    }
  }, 60_000);

  it("rejects a start that is not a multiple of the block size", () => {
    const q = bigQueries[0] as Query;
    expect(() => runQuery(big, q, FOREVER, { range: { start: 100, end: BLOCK } })).toThrow(RangeError);
  });
});

function blockyRecords(): UnitRecord[] {
  return bigRecords.map((r) => {
    const block = Math.floor(r.id / BLOCK);
    if (block === 1) return { ...r, rentYen: null, walkMin: r.id % 2 === 0 ? null : 7 };
    if (block === 2) return { ...r, rentYen: 1000 * (r.id % 50), floor: 3, habitable: 2 };
    if (block === 3) return { ...r, floorAreaMm2: r.id % 11 === 0 ? -0 : ((r.id % 7) - 3) * 0.5 };
    return r;
  });
}

const all: Pred = { op: "and", of: [] };
const rentAsc = { field: "rentYen", dir: "asc" } as const;
const rentDesc = { field: "rentYen", dir: "desc" } as const;
const areaDesc = { field: "floorAreaMm2", dir: "desc" } as const;

function edgeQueries(n: number): Query[] {
  const q = (id: string, where: Pred, extra: Partial<Query> = {}): Query => ({ id, where, offset: 0, limit: 20, ...extra });
  return [
    q("deep-area-desc", all, { orderBy: areaDesc, offset: Math.floor(n / 2) }),
    q("deep-area-asc", all, { orderBy: { field: "floorAreaMm2", dir: "asc" }, offset: Math.floor(n / 3), limit: 300 }),
    q("unknown-tail-desc", all, { orderBy: rentDesc, offset: Math.floor(n * 0.9) }),
    q("unknown-tail-asc", all, { orderBy: rentAsc, offset: n - 5 }),
    q("habitable-desc-ties", all, { orderBy: { field: "habitable", dir: "desc" }, offset: Math.floor(n / 4), limit: 70 }),
    q("matches-at-the-end", { op: "range", field: "rentYen", min: 380_000 }, { orderBy: rentAsc }),
    q("capped-walk-asc", { op: "range", field: "floorAreaMm2", min: 119_000_000 }, { orderBy: { field: "floorAreaMm2", dir: "asc" } }),
    q("capped-walk-desc", { op: "range", field: "rentYen", max: 1000 }, { orderBy: rentDesc, offset: 5 }),
    q("matches-at-the-end-desc", { op: "range", field: "rentYen", max: 31_000 }, { orderBy: rentDesc, offset: 3 }),
    q("not-out-of-range", { op: "not", of: { op: "range", field: "rentYen", max: -1 } }, { orderBy: rentDesc }),
    q("not-fully-in-range", { op: "not", of: { op: "range", field: "rentYen", min: 0 } }),
    q("not-open-range", { op: "or", of: [{ op: "not", of: { op: "range", field: "walkMin" } }, { op: "is", field: "corner", value: true }] }),
    q("not-and-range", { op: "not", of: { op: "and", of: [{ op: "range", field: "floor", min: 3, max: 3 }, { op: "range", field: "habitable", max: 2 }] } }, { offset: 100 }),
    q("no-match", { op: "range", field: "rentYen", max: -1 }, { orderBy: rentAsc }),
    q("offset-past-count", { op: "range", field: "walkMin", max: 3 }, { orderBy: areaDesc, offset: n }),
    q("offset-at-count", { op: "range", field: "habitable", min: 99 }, { orderBy: areaDesc, offset: 0 }),
    q("limit-zero", all, { orderBy: rentAsc, offset: 10, limit: 0 }),
    q("deep-no-order", { op: "range", field: "floor", max: 10 }, { offset: Math.floor(n / 3), limit: 40 }),
    q("filtered-deep-desc", { op: "or", of: [{ op: "range", field: "walkMin", max: 5 }, { op: "not", of: { op: "known", field: "walkMin" } }] }, { orderBy: rentDesc, offset: Math.floor(n / 5) }),
  ];
}

describe("the planned path: sort permutations, block summaries, and counts by popcount", () => {
  let blockyRecs: UnitRecord[];
  let blocky: Corpus;
  beforeAll(() => {
    blockyRecs = blockyRecords();
    blocky = build(blockyRecs, { dedupeShapes: true, shapesPerChunk: 20000 });
  });

  it("orders each permutation by value, ties and unknowns by id, unknowns last", () => {
    const sorts = buildSortIndexes(blocky);
    for (const field of NUMERIC) {
      const s = sorts[field]!;
      const keyOf = (id: number): number | null => blockyRecs[id]![field];
      const want = blockyRecs.map((r) => r.id).sort((a, b) => {
        const ka = keyOf(a);
        const kb = keyOf(b);
        if (ka !== kb) {
          if (ka === null) return 1;
          if (kb === null) return -1;
          return ka - kb;
        }
        return a - b;
      });
      expect(s.known, field).toBe(blockyRecs.filter((r) => r[field] !== null).length);
      expect(Array.from(s.perm), field).toEqual(want);
    }
  });

  it("runQuery equals the oracle on edge cases, with and without bitmaps", () => {
    const sorts = buildSortIndexes(blocky);
    const summaries = buildBlockSummaries(blocky);
    const bitmaps = buildBitmaps(blocky);
    for (const q of edgeQueries(BIG)) {
      const want = runOracle(blockyRecs, q, FOREVER);
      expect(runQuery(blocky, q, FOREVER, { sorts, summaries }), q.id).toEqual(want);
      expect(runQuery(blocky, q, FOREVER, { sorts, summaries, bitmaps }), `${q.id} bitmaps`).toEqual(want);
      expect(runQuery(blocky, q, FOREVER, { summaries }), `${q.id} summaries only`).toEqual(want);
    }
  }, 60_000);

  it("runQuery equals the plain engine on the generated queries, and drops only the digest without hitHash", () => {
    for (const [corpus, queries, expected] of [
      [big, bigQueries, bigExpected],
      [small, smallQueries, smallExpected],
    ] as const) {
      const sorts = buildSortIndexes(corpus);
      const summaries = buildBlockSummaries(corpus);
      const bitmaps = buildBitmaps(corpus);
      for (const [i, q] of queries.entries()) {
        const want = expected[i]!;
        expect(runQuery(corpus, q, FOREVER, { sorts, summaries, bitmaps }), q.id).toEqual(want);
        expect(runQuery(corpus, q, FOREVER, { sorts, summaries, hitHash: false }), `${q.id} no digest`).toEqual({ count: want.count, ids: want.ids });
      }
    }
  }, 60_000);

  it("runQuery with a range and the planned path equals the plain engine with that range", () => {
    const sorts = buildSortIndexes(blocky);
    const summaries = buildBlockSummaries(blocky);
    for (const q of edgeQueries(BIG)) {
      for (const range of [
        { start: BLOCK, end: 3 * BLOCK },
        { start: 3 * BLOCK, end: BIG },
      ]) {
        expect(runQuery(blocky, q, FOREVER, { range, sorts, summaries }), `${q.id} ${range.start}`).toEqual(runQuery(blocky, q, FOREVER, { range }));
      }
    }
  }, 60_000);

  for (const threads of [1, 3, 4]) {
    it(`QueryPool with ${threads} threads equals the oracle on edge cases and the plain engine on the generated queries`, async () => {
      const sorts = buildSortIndexes(blocky, { shared: true });
      const pool = await QueryPool.create(blocky, { threads, sorts, summaries: buildBlockSummaries(blocky), bitmaps: buildBitmaps(blocky, { shared: true }) });
      const bigPool = await QueryPool.create(big, { threads, sorts: buildSortIndexes(big, { shared: true }), summaries: buildBlockSummaries(big) });
      try {
        for (const q of edgeQueries(BIG)) {
          const want = runOracle(blockyRecs, q, FOREVER);
          expect(await pool.run(q, FOREVER), q.id).toEqual(want);
          expect(await pool.run(q, FOREVER, { hitHash: false }), `${q.id} no digest`).toEqual({ count: want.count, ids: want.ids });
        }
        await expectPoolMatches(bigPool, bigQueries, bigExpected);
      } finally {
        await pool.close();
        await bigPool.close();
      }
    }, 60_000);
  }

  it("the pool rejects with BudgetExceeded on the planned path, then keeps working", async () => {
    const pool = await QueryPool.create(big, { threads: 3, sorts: buildSortIndexes(big, { shared: true }) });
    try {
      const q = bigQueries[0] as Query;
      await expect(pool.run(q, { deadline: performance.now() - 1 })).rejects.toBeInstanceOf(BudgetExceeded);
      expect(await pool.run(q, FOREVER)).toEqual(bigExpected[0]);
    } finally {
      await pool.close();
    }
  });
});
