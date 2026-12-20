import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CorpusBuilder, decode, runQuery } from "./columnar.ts";
import type { BuilderOptions } from "./columnar.ts";
import { BudgetExceeded, DIR8, FEATURES, Rng, SPACE_KINDS } from "./model.ts";
import type { Budget, Corpus, NullableField, NumField, Pred, Query, ShapePattern, UnitRecord } from "./model.ts";
import { runOracle } from "./oracle.ts";
import { openShapeStore, writeShapeStore } from "./shape-file.ts";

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

function randomQuery(rng: Rng, i: number, n: number): Query {
  const orderBy = rng.float() < 0.6 ? { field: rng.pick(NUMERIC), dir: rng.pick(["asc", "desc"] as const) } : undefined;
  const r = rng.float();
  const offset = r < 0.5 ? 0 : r < 0.8 ? rng.int(0, 60) : r < 0.9 ? rng.int(0, n) : r < 0.95 ? n + rng.int(0, 100) : 5000;
  const limit = rng.float() < 0.1 ? 0 : rng.float() < 0.1 ? 6000 : rng.int(1, 50);
  const base = { id: `q${i}`, where: randomPred(rng, 4), offset, limit };
  return orderBy === undefined ? base : { ...base, orderBy };
}

function build(records: readonly UnitRecord[], opts: BuilderOptions): Corpus {
  const b = new CorpusBuilder(opts);
  for (const r of records) b.append(r);
  return b.finish();
}

const N = 5000;
const Q = 500;
let tmp: string;
let records: UnitRecord[];
let queries: Query[];
let expected: ReturnType<typeof runOracle>[];

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madori-search-"));
  records = randomRecords(N, 20240607);
  const rng = new Rng(77);
  queries = Array.from({ length: Q }, (_, i) => randomQuery(rng, i, N));
  expected = queries.map((q) => runOracle(records, q, FOREVER));
}, 120_000);

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("generated workload", () => {
  it("is selective enough to mean something", () => {
    const partial = expected.filter((e) => e.count > 0 && e.count < N).length;
    expect(partial).toBeGreaterThan(150);
    expect(expected.some((e) => e.ids.length === 0 && e.count > 0)).toBe(true);
  });
});

describe("runQuery equals runOracle", () => {
  const configs: [string, BuilderOptions][] = [
    ["plain", { shapesPerChunk: 700 }],
    ["dedupe", { dedupeShapes: true, shapesPerChunk: 700 }],
    ["shared", { shared: true, shapesPerChunk: 700 }],
    ["shared and dedupe", { shared: true, dedupeShapes: true }],
  ];
  for (const [name, opts] of configs) {
    it(name, () => {
      const corpus = build(records, opts);
      queries.forEach((q, i) => expect(runQuery(corpus, q, FOREVER), q.id).toEqual(expected[i]));
    });
  }

  it("shared corpus lives on shared memory", () => {
    const corpus = build(records.slice(0, 50), { shared: true, shapesPerChunk: 20 });
    expect(corpus.rentYen.buffer).toBeInstanceOf(SharedArrayBuffer);
    for (const chunk of corpus.shapes.chunks()) expect(chunk.nodeKind.buffer).toBeInstanceOf(SharedArrayBuffer);
  });

  it("file-backed shape store", () => {
    const corpus = build(records, { shapesPerChunk: 700 });
    const file = path.join(tmp, "shapes.bin");
    writeShapeStore(corpus.shapes, file);
    const store = openShapeStore(file);
    try {
      const filed: Corpus = { ...corpus, shapes: store };
      queries.forEach((q, i) => expect(runQuery(filed, q, FOREVER), q.id).toEqual(expected[i]));
      expect(decode(filed, 1234)).toEqual(records[1234]);
    } finally {
      store.close();
    }
  });

  it("file store streams the same chunks it was given", () => {
    const corpus = build(records.slice(0, 1500), { dedupeShapes: true, shapesPerChunk: 400 });
    const file = path.join(tmp, "stream.bin");
    writeShapeStore(corpus.shapes, file);
    const store = openShapeStore(file);
    try {
      expect(store.count).toBe(corpus.shapes.count);
      const expectedChunks = [...corpus.shapes.chunks()];
      let i = 0;
      for (const chunk of store.chunks()) {
        const want = expectedChunks[i++]!;
        expect(chunk.first).toBe(want.first);
        expect(chunk.count).toBe(want.count);
        if (chunk.form !== "links" || want.form !== "links") throw new Error("expected link chunks");
        for (const key of ["nodeOff", "nodeKind", "linkOff", "linkA", "linkB", "pairBloom"] as const) {
          expect(Array.from(chunk[key])).toEqual(Array.from(want[key]));
        }
      }
      expect(i).toBe(expectedChunks.length);
    } finally {
      store.close();
    }
  });
});

describe("decode", () => {
  for (const dedupeShapes of [false, true]) {
    it(`round-trips every record (dedupe ${dedupeShapes})`, () => {
      const corpus = build(records, { dedupeShapes, shapesPerChunk: 900 });
      for (const r of records) expect(decode(corpus, r.id)).toEqual(r);
      if (dedupeShapes) expect(corpus.shapes.count).toBeLessThan(N);
      else expect(corpus.shapes.count).toBe(N);
    });
  }

  it("rejects rows out of order", () => {
    const b = new CorpusBuilder();
    b.append(records[0]!);
    expect(() => b.append(records[2]!)).toThrow();
  });
});

function record(id: number, over: Partial<UnitRecord> = {}): UnitRecord {
  return {
    id,
    layout: "1K",
    habitable: 1,
    floorAreaMm2: 25_000_000,
    dir8: "N",
    corner: false,
    topFloor: false,
    floor: 1,
    rentYen: 100_000,
    walkMin: 5,
    features: [],
    shape: { kinds: ["exterior", "western"], links: [[0, 1]] },
    ...over,
  };
}

function both(rs: UnitRecord[], q: Omit<Query, "id" | "offset" | "limit"> & Partial<Query>): number[] {
  const query: Query = { id: "t", offset: 0, limit: 100, ...q };
  const fromOracle = runOracle(rs, query, FOREVER);
  const fromColumns = runQuery(build(rs, {}), query, FOREVER);
  expect(fromColumns).toEqual(fromOracle);
  return [...fromColumns.ids];
}

describe("Kleene rules", () => {
  const states = [true, false, null] as const;
  const grid = states.flatMap((corner, i) => states.map((topFloor, j) => record(i * 3 + j, { corner, topFloor })));
  const c: Pred = { op: "is", field: "corner", value: true };
  const t: Pred = { op: "is", field: "topFloor", value: true };

  it("and is false when any child is false, even beside unknown", () => {
    expect(both(grid, { where: { op: "and", of: [c, t] } })).toEqual([0]);
    expect(both(grid, { where: { op: "not", of: { op: "and", of: [c, t] } } })).toEqual([1, 3, 4, 5, 7]);
  });

  it("or is true when any child is true, even beside unknown", () => {
    expect(both(grid, { where: { op: "or", of: [c, t] } })).toEqual([0, 1, 2, 3, 6]);
    expect(both(grid, { where: { op: "not", of: { op: "or", of: [c, t] } } })).toEqual([4]);
  });

  it("not of unknown stays excluded", () => {
    expect(both(grid, { where: { op: "not", of: c } })).toEqual([3, 4, 5]);
  });

  it("known is never unknown", () => {
    expect(both(grid, { where: { op: "not", of: { op: "known", field: "corner" } } })).toEqual([6, 7, 8]);
    expect(both(grid, { where: { op: "known", field: "corner" } })).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("empty and is true and empty or is false", () => {
    expect(both(grid, { where: { op: "and", of: [] }, limit: 3 })).toEqual([0, 1, 2]);
    expect(both(grid, { where: { op: "or", of: [] } })).toEqual([]);
  });

  it("in is unknown on an unknown value and range is inclusive", () => {
    const rs = [
      record(0, { layout: "1K", rentYen: 100 }),
      record(1, { layout: null, rentYen: null }),
      record(2, { layout: "2LDK", rentYen: 200 }),
    ];
    expect(both(rs, { where: { op: "in", field: "layout", values: ["1K", "2LDK"] } })).toEqual([0, 2]);
    expect(both(rs, { where: { op: "not", of: { op: "in", field: "layout", values: ["1K"] } } })).toEqual([2]);
    expect(both(rs, { where: { op: "range", field: "rentYen", min: 100, max: 200 } })).toEqual([0, 2]);
    expect(both(rs, { where: { op: "range", field: "rentYen", min: 101 } })).toEqual([2]);
    expect(both(rs, { where: { op: "not", of: { op: "range", field: "rentYen", max: 100 } } })).toEqual([2]);
  });

  it("hasAll and hasAny are never unknown", () => {
    const [a, b] = FEATURES as [string, string];
    const rs = [record(0, { features: [a] }), record(1, { features: [a, b] }), record(2)];
    expect(both(rs, { where: { op: "hasAll", values: [a, b] } })).toEqual([1]);
    expect(both(rs, { where: { op: "hasAny", values: [b, "no_such_feature"] } })).toEqual([1]);
    expect(both(rs, { where: { op: "hasAll", values: [a, "no_such_feature"] } })).toEqual([]);
    expect(both(rs, { where: { op: "not", of: { op: "hasAny", values: [a] } } })).toEqual([2]);
  });

  it("unknown sort keys come last in both directions, ties by id", () => {
    const rents = [300, null, 100, 200, null, 100];
    const rs = rents.map((rentYen, id) => record(id, { rentYen }));
    const all: Pred = { op: "and", of: [] };
    expect(both(rs, { where: all, orderBy: { field: "rentYen", dir: "asc" } })).toEqual([2, 5, 3, 0, 1, 4]);
    expect(both(rs, { where: all, orderBy: { field: "rentYen", dir: "desc" } })).toEqual([0, 3, 2, 5, 1, 4]);
    expect(both(rs, { where: all, orderBy: { field: "rentYen", dir: "desc" }, offset: 2, limit: 3 })).toEqual([2, 5, 1]);
    expect(both(rs, { where: all, orderBy: { field: "rentYen", dir: "asc" }, offset: 10, limit: 3 })).toEqual([]);
  });

  it("deep pages beyond the bounded selection stay correct", () => {
    const rs = randomRecords(3000, 5);
    const all: Pred = { op: "known", field: "rentYen" };
    for (const dir of ["asc", "desc"] as const) {
      both(rs, { where: all, orderBy: { field: "rentYen", dir }, offset: 2000, limit: 9000 });
      both(rs, { where: all, orderBy: { field: "rentYen", dir }, offset: 8190, limit: 5 });
    }
  });
});

describe("shape patterns", () => {
  it("agree on many small random shapes, clique sizes 1 to 7", () => {
    const rng = new Rng(4242);
    const rs = Array.from({ length: 1500 }, (_, id) => {
      const spaces = rng.int(1, 12);
      const dense = rng.float() < 0.3;
      const shape = randomShape(rng, spaces, dense ? spaces * 5 : rng.int(0, spaces + 2), dense ? ["western"] : KINDS);
      return record(id, { shape });
    });
    const corpus = build(rs, { shapesPerChunk: 200 });
    for (let i = 0; i < 80; i++) {
      const pattern: ShapePattern =
        i % 4 === 3
          ? { kind: "clique", of: i % 8 === 3 ? "western" : rng.pick(KINDS), size: rng.int(1, 7) }
          : randomPattern(rng);
      const q: Query = { id: `s${i}`, where: { op: "shape", pattern }, offset: 0, limit: 1500 };
      expect(runQuery(corpus, q, FOREVER), JSON.stringify(pattern)).toEqual(runOracle(rs, q, FOREVER));
    }
  });

  it("handles the stated edge cases", () => {
    const shape = (kinds: string[], links: [number, number][]) => record(0, { shape: { kinds: ["exterior", ...kinds], links } });
    const check = (r: UnitRecord, pattern: ShapePattern, want: boolean) => {
      const q: Query = { id: "e", where: { op: "shape", pattern }, offset: 0, limit: 1 };
      expect(runOracle([r], q, FOREVER).count).toBe(want ? 1 : 0);
      expect(runQuery(build([r], {}), q, FOREVER).count).toBe(want ? 1 : 0);
    };
    const [a, b] = KINDS as [string, string];
    const repeated = shape([a, a], [[1, 2], [2, 1], [1, 2]]);
    check(repeated, { kind: "cycle" }, false);
    check(shape([a, a, a], [[1, 2], [2, 3], [1, 3]]), { kind: "cycle" }, true);
    check(shape([a, a, a], [[0, 1], [0, 2], [0, 3], [1, 2], [2, 3]]), { kind: "cycle" }, false);
    check(shape([a, b], [[1, 2]]), { kind: "noLink", from: [a], to: [b] }, false);
    check(shape([a, b], [[1, 2]]), { kind: "noLink", from: [b], to: [a] }, false);
    check(shape([a, b], [[0, 1]]), { kind: "noLink", from: [a], to: [b] }, true);
    check(shape([a, b], [[0, 1], [1, 2]]), { kind: "reachAvoiding", targets: [b], avoid: [a] }, false);
    check(shape([a, b], [[0, 1], [1, 2]]), { kind: "reachAvoiding", targets: [b], avoid: [] }, true);
    check(shape([a], [[0, 1]]), { kind: "reachAvoiding", targets: [b], avoid: [] }, false);
    check(shape([b, b], [[0, 1]]), { kind: "reachAvoiding", targets: [b], avoid: [] }, false);
    check(shape([a, a, a], [[1, 2], [2, 3], [1, 3], [1, 2]]), { kind: "clique", of: a, size: 3 }, true);
    check(shape([a, a, a], [[1, 2], [2, 3]]), { kind: "clique", of: a, size: 3 }, false);
    check(shape([a, a], [[1, 1]]), { kind: "clique", of: a, size: 2 }, false);
  });
});

describe("budget", () => {
  const turan = (): UnitRecord["shape"] => {
    const spaces = 40;
    const links: [number, number][] = [];
    for (let i = 1; i <= spaces; i++) for (let j = i + 1; j <= spaces; j++) if (i % 5 !== j % 5) links.push([i, j]);
    return { kinds: ["exterior", ...Array.from({ length: spaces }, () => "western")], links };
  };
  const rs = Array.from({ length: 300 }, (_, id) => record(id, { shape: turan() }));
  const clique = (size: number): Query => ({
    id: `k${size}`,
    where: { op: "shape", pattern: { kind: "clique", of: "western", size } },
    offset: 0,
    limit: 1,
  });

  it("a size 6 clique over dense 40 node shapes exceeds 50 ms in both engines", () => {
    const corpus = build(rs, {});
    expect(() => runQuery(corpus, clique(6), { deadline: performance.now() + 50 })).toThrow(BudgetExceeded);
    expect(() => runOracle(rs, clique(6), { deadline: performance.now() + 50 })).toThrow(BudgetExceeded);
  });

  it("still answers correctly without a deadline", () => {
    const corpus = build(rs.slice(0, 20), {});
    expect(runQuery(corpus, clique(6), FOREVER).count).toBe(0);
    expect(runQuery(corpus, clique(5), FOREVER).count).toBe(20);
    expect(runOracle(rs.slice(0, 1), clique(5), FOREVER).count).toBe(1);
  });

  it("a deadline already passed throws in both engines, and names the query", () => {
    const corpus = build(records.slice(0, 10), {});
    const q = queries[0]!;
    const late = { deadline: performance.now() - 1 };
    expect(() => runQuery(corpus, q, late)).toThrow(BudgetExceeded);
    expect(() => runOracle(records.slice(0, 10), q, late)).toThrow(BudgetExceeded);
    try {
      runQuery(corpus, q, late);
    } catch (e) {
      expect((e as BudgetExceeded).queryId).toBe(q.id);
    }
  });
});

