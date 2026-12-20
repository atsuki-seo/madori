import { describe, expect, it } from "vitest";
import { bitmapBytes, buildBitmaps } from "./bitmaps.ts";
import { CorpusBuilder, runQuery } from "./columnar.ts";
import type { BuilderOptions } from "./columnar.ts";
import { DIR8, FEATURES, Rng, SPACE_KINDS } from "./model.ts";
import type { Budget, Corpus, NullableField, NumField, Pred, Query, UnitRecord } from "./model.ts";
import { runOracle } from "./oracle.ts";

const FOREVER: Budget = { deadline: Infinity };
const LAYOUTS = ["1R", "1K", "1DK", "1LDK", "2LDK", "3LDK"];
const KINDS = SPACE_KINDS.slice(0, 4);
const NULLABLE: readonly NullableField[] = ["layout", "dir8", "corner", "topFloor", "floor", "rentYen", "walkMin"];
const NUMERIC: readonly NumField[] = ["habitable", "floorAreaMm2", "floor", "rentYen", "walkMin"];
const BLOCK = 65536;

function maybeNull<T>(rng: Rng, p: number, make: () => T): T | null {
  return rng.float() < p ? null : make();
}

function shapePool(rng: Rng): UnitRecord["shape"][] {
  return Array.from({ length: 24 }, () => {
    const spaces = rng.int(1, 6);
    const kinds = ["exterior", ...Array.from({ length: spaces }, () => rng.pick(KINDS))];
    const links: [number, number][] = [];
    for (let i = rng.int(0, spaces + 2); i > 0; i--) {
      const a = rng.int(0, spaces);
      const b = (a + rng.int(1, spaces)) % (spaces + 1);
      links.push([a, b]);
    }
    return { kinds, links };
  });
}

function randomRecords(n: number, seed: number, nullRate = 0.3): UnitRecord[] {
  const rng = new Rng(seed);
  const pool = shapePool(rng);
  return Array.from({ length: n }, (_, id) => ({
    id,
    layout: maybeNull(rng, nullRate, () => rng.pick(LAYOUTS)),
    habitable: rng.int(0, 6),
    floorAreaMm2: rng.int(10, 120) * 1_000_000,
    dir8: maybeNull(rng, nullRate, () => rng.pick(DIR8)),
    corner: maybeNull(rng, nullRate, () => rng.float() < 0.5),
    topFloor: maybeNull(rng, nullRate, () => rng.float() < 0.2),
    floor: maybeNull(rng, nullRate, () => rng.int(-2, 30)),
    rentYen: maybeNull(rng, nullRate, () => rng.int(30, 400) * 1000),
    walkMin: maybeNull(rng, nullRate, () => rng.int(0, 30)),
    features: FEATURES.filter(() => rng.float() < 0.15),
    shape: rng.pick(pool),
  }));
}

function build(records: readonly UnitRecord[], opts: BuilderOptions = {}): Corpus {
  const b = new CorpusBuilder(opts);
  for (const r of records) b.append(r);
  return b.finish();
}

function randomLeaf(rng: Rng): Pred {
  switch (rng.int(0, 7)) {
    case 0:
      return { op: "known", field: rng.pick(NULLABLE) };
    case 1:
      return { op: "in", field: "layout", values: Array.from({ length: rng.int(0, 3) }, () => rng.pick(LAYOUTS)) };
    case 2:
      return { op: "in", field: "dir8", values: Array.from({ length: rng.int(0, 4) }, () => rng.pick(DIR8)) };
    case 3: {
      const field = rng.pick(NUMERIC);
      const bound = (): number => {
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
      };
      const a = bound();
      const b = bound();
      return rng.float() < 0.5 ? { op: "range", field, min: a } : { op: "range", field, min: Math.min(a, b), max: Math.max(a, b) };
    }
    case 4:
      return { op: "is", field: rng.pick(["corner", "topFloor"] as const), value: rng.float() < 0.5 };
    case 5: {
      const values = Array.from({ length: rng.int(0, 3) }, () => rng.pick(FEATURES));
      if (rng.float() < 0.05) values.push("no_such_feature");
      return { op: rng.pick(["hasAll", "hasAny"] as const), values };
    }
    default:
      return rng.float() < 0.5
        ? { op: "shape", pattern: { kind: "cycle" } }
        : { op: "shape", pattern: { kind: "noLink", from: [rng.pick(KINDS)], to: [rng.pick(KINDS)] } };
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

function randomQueries(seed: number, count: number): Query[] {
  const rng = new Rng(seed);
  return Array.from({ length: count }, (_, i) => {
    const base = { id: `q${i}`, where: randomPred(rng, 4), offset: rng.float() < 0.7 ? 0 : rng.int(0, 200), limit: rng.int(0, 60) };
    return rng.float() < 0.5 ? { ...base, orderBy: { field: rng.pick(NUMERIC), dir: rng.pick(["asc", "desc"] as const) } } : base;
  });
}

function expectSame(corpus: Corpus, records: readonly UnitRecord[], queries: readonly Query[], oracleEvery: number): void {
  const bitmaps = buildBitmaps(corpus);
  queries.forEach((q, i) => {
    const plain = runQuery(corpus, q, FOREVER);
    expect(runQuery(corpus, q, FOREVER, { bitmaps }), q.id).toEqual(plain);
    if (i % oracleEvery === 0) expect(plain, q.id).toEqual(runOracle(records, q, FOREVER));
  });
}

describe("bitmaps equal the plain engine and the oracle", () => {
  const small = randomRecords(3000, 11);
  const smallQueries = randomQueries(5, 400);
  for (const dedupeShapes of [false, true]) {
    it(`3000 rows, dedupe ${dedupeShapes}`, () => {
      expectSame(build(small, { dedupeShapes, shapesPerChunk: 500 }), small, smallQueries, 1);
    });
  }

  it("several blocks with a partial last block", () => {
    const records = randomRecords(2 * BLOCK + 3001, 23);
    const corpus = build(records, { dedupeShapes: true });
    expectSame(corpus, records, randomQueries(9, 300), 10);
  });

  it("a last block shorter than one word and a corpus of one block", () => {
    for (const n of [BLOCK, BLOCK + 5, 31, 32, 33]) {
      const records = randomRecords(n, n);
      expectSame(build(records, { dedupeShapes: true }), records, randomQueries(n, 60), 6);
    }
  });

  it("shared bitmaps give the same words", () => {
    const corpus = build(small);
    const a = buildBitmaps(corpus);
    const b = buildBitmaps(corpus, { shared: true });
    expect(b.known.rentYen.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(bitmapBytes(b)).toBe(bitmapBytes(a));
    expect(Array.from(b.features[3] as Uint32Array)).toEqual(Array.from(a.features[3] as Uint32Array));
  });
});

describe("each leaf with unknown values", () => {
  function check(records: readonly UnitRecord[], where: Pred): number {
    const corpus = build(records);
    const q: Query = { id: "t", where, offset: 0, limit: records.length };
    const bitmaps = buildBitmaps(corpus);
    const got = runQuery(corpus, q, FOREVER, { bitmaps });
    expect(got).toEqual(runQuery(corpus, q, FOREVER));
    expect(got).toEqual(runOracle(records, q, FOREVER));
    return got.count;
  }

  const rows = randomRecords(200, 3, 0.4);
  const withoutNullLayout = rows.map((r) => ({ ...r, layout: r.layout ?? "1R" }));

  it("in layout, with and without an unknown layout in the corpus", () => {
    expect(check(rows, { op: "in", field: "layout", values: ["1R", "2LDK"] })).toBeGreaterThan(0);
    expect(check(rows, { op: "not", of: { op: "in", field: "layout", values: ["1R", "2LDK"] } })).toBeGreaterThan(0);
    expect(check(rows, { op: "in", field: "layout", values: [] })).toBe(0);
    expect(check(rows, { op: "in", field: "layout", values: ["no-such-layout"] })).toBe(0);
    expect(check(withoutNullLayout, { op: "not", of: { op: "in", field: "layout", values: ["1R"] } })).toBeGreaterThan(0);
  });

  it("in dir8, including values outside the vocabulary", () => {
    expect(check(rows, { op: "in", field: "dir8", values: ["N", "SE", "SE"] })).toBeGreaterThan(0);
    expect(check(rows, { op: "not", of: { op: "in", field: "dir8", values: ["N", "SE"] } })).toBeGreaterThan(0);
    expect(check(rows, { op: "in", field: "dir8", values: ["north"] })).toBe(0);
  });

  it("is on corner and topFloor", () => {
    for (const field of ["corner", "topFloor"] as const) {
      for (const value of [true, false]) {
        expect(check(rows, { op: "is", field, value })).toBeGreaterThan(0);
        expect(check(rows, { op: "not", of: { op: "is", field, value } })).toBeGreaterThan(0);
      }
    }
  });

  it("hasAll and hasAny across both feature words", () => {
    const low = FEATURES[0] as string;
    const high = FEATURES[FEATURES.length - 1] as string;
    const all = FEATURES.map((_, i) => i);
    const recs = rows.map((r, i) => ({ ...r, features: i % 3 === 0 ? all.map((k) => FEATURES[k] as string) : i % 3 === 1 ? [low] : [high] }));
    expect(check(recs, { op: "hasAll", values: [low, high] })).toBeGreaterThan(0);
    expect(check(recs, { op: "hasAny", values: [low, high] })).toBe(200);
    expect(check(recs, { op: "hasAll", values: [] })).toBe(200);
    expect(check(recs, { op: "hasAny", values: [] })).toBe(0);
    expect(check(recs, { op: "hasAll", values: [low, "no_such_feature"] })).toBe(0);
    expect(check(recs, { op: "not", of: { op: "hasAny", values: [high] } })).toBeGreaterThan(0);
  });

  it("known on every nullable field", () => {
    for (const field of NULLABLE) {
      expect(check(rows, { op: "known", field })).toBeGreaterThan(0);
      expect(check(rows, { op: "not", of: { op: "known", field } })).toBeGreaterThan(0);
    }
    expect(check(withoutNullLayout, { op: "known", field: "layout" })).toBe(200);
  });

  it("range still scans and combines with bitmap leaves", () => {
    const where: Pred = {
      op: "and",
      of: [
        { op: "range", field: "rentYen", max: 200_000 },
        { op: "or", of: [{ op: "in", field: "dir8", values: ["S"] }, { op: "is", field: "corner", value: true }] },
      ],
    };
    expect(check(rows, where)).toBeGreaterThan(0);
  });
});

describe("bitmapBytes", () => {
  it("counts one bit per row for each value", () => {
    const corpus = build(randomRecords(64, 1));
    const b = buildBitmaps(corpus);
    const maps = corpus.layoutDict.length + 9 + 3 + 3 + FEATURES.length + 3;
    expect(bitmapBytes(b)).toBe(maps * 8);
  });
});

describe("bitmaps from another corpus", () => {
  it("are refused when the layout dictionaries differ", () => {
    const rows = randomRecords(300, 11, 0.2);
    const a = build(rows);
    const b = build([...rows].reverse().map((r, i) => ({ ...r, id: i })));
    expect(b.layoutDict).not.toEqual(a.layoutDict);
    const q: Query = { id: "t", where: { op: "in", field: "layout", values: ["1K"] }, offset: 0, limit: 10 };
    expect(() => runQuery(b, q, FOREVER, { bitmaps: buildBitmaps(a) })).toThrow(/another layout dictionary/);
  });
});
