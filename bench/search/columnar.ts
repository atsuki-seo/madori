import {
  DIR8,
  FEATURES,
  HitHasher,
  NODE_KINDS,
  TRI_FALSE,
  TRI_TRUE,
  TRI_UNKNOWN,
  UNKNOWN_I16,
  UNKNOWN_U32,
  UNKNOWN_U8,
  WIDE_NODES,
  numColumn,
  pairBit,
} from "./model.ts";
import { UNKNOWN_DIR8 } from "./bitmaps.ts";
import type {
  BlockSummaries,
  Budget,
  ColumnSummary,
  Corpus,
  Pred,
  Query,
  QueryResult,
  ShapeChunk,
  ShapeFacts,
  ShapeForm,
  ShapeStore,
  SortIndex,
  SortIndexes,
  UnitRecord,
  ValueBitmaps,
} from "./model.ts";
import { Ticker, appendAdjacency, compileShape, evalShape, factKey } from "./shape.ts";
import { logicalParts, walkParts } from "./sorted.ts";
import type { CompiledShape } from "./shape.ts";

export interface IndexedShapeStore extends ShapeStore {
  chunkOf(shapeId: number): ShapeChunk;
}

export const BLOCK = 65536;
const WORDS = BLOCK / 32;
const HEAP_LIMIT = 8192;

type TypedCtor<T> = { new (buffer: ArrayBufferLike): T; readonly BYTES_PER_ELEMENT: number };

function alloc<T>(ctor: TypedCtor<T>, length: number, shared: boolean): T {
  const bytes = length * ctor.BYTES_PER_ELEMENT;
  return new ctor(shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
}

function grown<T extends { readonly length: number; set(a: T): void; subarray(a: number, b: number): T }>(
  old: T,
  make: (n: number) => T,
  cap: number,
): T {
  const next = make(cap);
  next.set(old);
  return next;
}

class MemoryShapeStore implements IndexedShapeStore {
  #last = 0;
  constructor(
    readonly count: number,
    readonly list: readonly ShapeChunk[],
  ) {}
  chunks(): Iterable<ShapeChunk> {
    return this.list;
  }
  chunkOf(shapeId: number): ShapeChunk {
    return findChunk(this.list, shapeId, this.#last, (i) => (this.#last = i));
  }
}

function findChunk(list: readonly ShapeChunk[], id: number, hint: number, remember: (i: number) => void): ShapeChunk {
  const h = list[hint];
  if (h !== undefined && id >= h.first && id < h.first + h.count) return h;
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if ((list[mid] as ShapeChunk).first <= id) lo = mid;
    else hi = mid - 1;
  }
  const found = list[lo];
  if (found === undefined || id < found.first || id >= found.first + found.count) {
    throw new Error(`shape ${id} is outside the store`);
  }
  remember(lo);
  return found;
}

const plainCache = new WeakMap<ShapeStore, readonly ShapeChunk[]>();

export function chunkLookup(store: ShapeStore): (shapeId: number) => ShapeChunk {
  if ("chunkOf" in store) {
    const indexed = store as IndexedShapeStore;
    return (id) => indexed.chunkOf(id);
  }
  let list = plainCache.get(store);
  if (list === undefined) {
    list = [...store.chunks()];
    plainCache.set(store, list);
  }
  const chunks = list;
  let last = 0;
  return (id) => findChunk(chunks, id, last, (i) => (last = i));
}

const KIND_INDEX = new Map<string, number>(NODE_KINDS.map((k, i) => [k, i]));
const FEATURE_INDEX = new Map<string, number>(FEATURES.map((k, i) => [k, i]));
const DIR8_INDEX = new Map<string, number>(DIR8.map((k, i) => [k, i]));

export interface BuilderOptions {
  readonly shared?: boolean;
  readonly dedupeShapes?: boolean;
  readonly shapesPerChunk?: number;
  readonly form?: ShapeForm;
}

export class CorpusBuilder {
  readonly #shared: boolean;
  readonly #dedupe: Map<string, number> | null;
  readonly #perChunk: number;
  readonly #form: ShapeForm;
  #n = 0;
  #cap = 0;
  #finished = false;

  #layoutCode = new Uint16Array(0);
  #habitable = new Uint8Array(0);
  #floorAreaMm2 = new Float64Array(0);
  #dir8 = new Uint8Array(0);
  #corner = new Uint8Array(0);
  #topFloor = new Uint8Array(0);
  #floor = new Int16Array(0);
  #rentYen = new Uint32Array(0);
  #walkMin = new Uint8Array(0);
  #featLo = new Uint32Array(0);
  #featHi = new Uint32Array(0);
  #shapeOf = new Uint32Array(0);

  readonly #layoutDict: (string | null)[] = [];
  readonly #layoutIndex = new Map<string | null, number>();

  readonly #chunks: ShapeChunk[] = [];
  #shapeCount = 0;
  #chunkShapes = 0;
  #nodeCount = 0;
  #linkCount = 0;
  #nodeOff = new Uint32Array(0);
  #nodeKind = new Uint8Array(0);
  #linkOff = new Uint32Array(0);
  #linkA = new Uint16Array(0);
  #linkB = new Uint16Array(0);
  #bloom = new Uint32Array(0);
  #adjCount = 0;
  #adjOff = new Uint32Array(0);
  #adj = new Uint16Array(0);
  #degree = new Uint8Array(0);
  #adjStart = new Uint32Array(0);
  #narrowCount = 0;
  #narrow = new Uint8Array(0);
  #wideCount = 0;
  #wide = new Uint16Array(0);

  constructor(opts: BuilderOptions = {}) {
    this.#shared = opts.shared ?? false;
    this.#dedupe = opts.dedupeShapes ? new Map() : null;
    this.#perChunk = opts.shapesPerChunk ?? 65536;
    this.#form = opts.form ?? "links";
    if (!Number.isInteger(this.#perChunk) || this.#perChunk < 1) throw new Error("shapesPerChunk must be a positive integer");
    this.#nodeOff = new Uint32Array(this.#perChunk + 1);
    this.#linkOff = new Uint32Array(this.#perChunk + 1);
    this.#bloom = new Uint32Array(this.#perChunk * 2);
    this.#nodeKind = new Uint8Array(1024);
    this.#linkA = new Uint16Array(1024);
    this.#linkB = new Uint16Array(1024);
    if (this.#form !== "links") {
      this.#adjOff = new Uint32Array(1025);
      this.#adj = new Uint16Array(2048);
    }
    if (this.#form === "compact") {
      this.#degree = new Uint8Array(1024);
      this.#adjStart = new Uint32Array(this.#perChunk);
      this.#narrow = new Uint8Array(2048);
    }
    this.#growRows(1024);
  }

  #growRows(cap: number): void {
    this.#layoutCode = grown(this.#layoutCode, (n) => new Uint16Array(n), cap);
    this.#habitable = grown(this.#habitable, (n) => new Uint8Array(n), cap);
    this.#floorAreaMm2 = grown(this.#floorAreaMm2, (n) => new Float64Array(n), cap);
    this.#dir8 = grown(this.#dir8, (n) => new Uint8Array(n), cap);
    this.#corner = grown(this.#corner, (n) => new Uint8Array(n), cap);
    this.#topFloor = grown(this.#topFloor, (n) => new Uint8Array(n), cap);
    this.#floor = grown(this.#floor, (n) => new Int16Array(n), cap);
    this.#rentYen = grown(this.#rentYen, (n) => new Uint32Array(n), cap);
    this.#walkMin = grown(this.#walkMin, (n) => new Uint8Array(n), cap);
    this.#featLo = grown(this.#featLo, (n) => new Uint32Array(n), cap);
    this.#featHi = grown(this.#featHi, (n) => new Uint32Array(n), cap);
    this.#shapeOf = grown(this.#shapeOf, (n) => new Uint32Array(n), cap);
    this.#cap = cap;
  }

  append(r: UnitRecord): void {
    if (this.#finished) throw new Error("the corpus is already finished");
    if (r.id !== this.#n) throw new Error(`rows must be appended in id order: expected ${this.#n}, got ${r.id}`);
    if (this.#n === this.#cap) this.#growRows(this.#cap * 2);
    const i = this.#n;

    let code = this.#layoutIndex.get(r.layout);
    if (code === undefined) {
      code = this.#layoutDict.length;
      if (code > 0xffff) throw new Error("too many distinct layouts");
      this.#layoutDict.push(r.layout);
      this.#layoutIndex.set(r.layout, code);
    }
    this.#layoutCode[i] = code;

    this.#habitable[i] = checkInt(r.habitable, 0, 255, "habitable");
    if (typeof r.floorAreaMm2 !== "number" || Number.isNaN(r.floorAreaMm2)) throw new Error("floorAreaMm2 must be a number");
    this.#floorAreaMm2[i] = r.floorAreaMm2;
    if (r.dir8 === null) this.#dir8[i] = UNKNOWN_U8;
    else {
      const d = DIR8_INDEX.get(r.dir8);
      if (d === undefined) throw new Error(`unknown dir8 ${r.dir8}`);
      this.#dir8[i] = d;
    }
    this.#corner[i] = tri(r.corner);
    this.#topFloor[i] = tri(r.topFloor);
    this.#floor[i] = r.floor === null ? UNKNOWN_I16 : checkInt(r.floor, UNKNOWN_I16 + 1, 32767, "floor");
    this.#rentYen[i] = r.rentYen === null ? UNKNOWN_U32 : checkInt(r.rentYen, 0, UNKNOWN_U32 - 1, "rentYen");
    this.#walkMin[i] = r.walkMin === null ? UNKNOWN_U8 : checkInt(r.walkMin, 0, UNKNOWN_U8 - 1, "walkMin");

    let lo = 0;
    let hi = 0;
    for (const f of r.features) {
      const bit = FEATURE_INDEX.get(f);
      if (bit === undefined) throw new Error(`unknown feature ${f}`);
      if (bit < 32) lo |= 1 << bit;
      else hi |= 1 << (bit - 32);
    }
    this.#featLo[i] = lo;
    this.#featHi[i] = hi;

    this.#shapeOf[i] = this.#appendShape(r);
    this.#n++;
  }

  #appendShape(r: UnitRecord): number {
    const { kinds, links } = r.shape;
    let key: string | undefined;
    if (this.#dedupe !== null) {
      key = kinds.join(",") + "|" + links.map((l) => l[0] + "-" + l[1]).join(",");
      const seen = this.#dedupe.get(key);
      if (seen !== undefined) return seen;
    }
    if (kinds.length > 65536) throw new Error("a shape has more than 65536 nodes");
    const compact = this.#form === "compact";
    if (compact && kinds.length > 65535) throw new Error("a compact shape has more than 65535 nodes");
    const sid = this.#shapeCount;
    const local = this.#chunkShapes;
    const n0 = this.#nodeCount;
    const l0 = compact ? 0 : this.#linkCount;
    if (n0 + kinds.length > this.#nodeKind.length) {
      this.#nodeKind = grown(this.#nodeKind, (n) => new Uint8Array(n), Math.max(this.#nodeKind.length * 2, n0 + kinds.length));
    }
    if (l0 + links.length > this.#linkA.length) {
      const cap = Math.max(this.#linkA.length * 2, l0 + links.length);
      this.#linkA = grown(this.#linkA, (n) => new Uint16Array(n), cap);
      this.#linkB = grown(this.#linkB, (n) => new Uint16Array(n), cap);
    }
    const nk = new Uint8Array(kinds.length);
    for (let k = 0; k < kinds.length; k++) {
      const idx = KIND_INDEX.get(kinds[k] as string);
      if (idx === undefined) throw new Error(`unknown node kind ${kinds[k]}`);
      nk[k] = idx;
    }
    let bloomLo = 0;
    let bloomHi = 0;
    for (const [a, b] of links) {
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= kinds.length || b >= kinds.length) {
        throw new Error(`link ${a}-${b} is outside the shape`);
      }
    }
    this.#nodeKind.set(nk, n0);
    for (let k = 0; k < links.length; k++) {
      const [a, b] = links[k] as readonly [number, number];
      this.#linkA[l0 + k] = a;
      this.#linkB[l0 + k] = b;
      const bit = pairBit(nk[a] as number, nk[b] as number);
      if (bit < 32) bloomLo |= 1 << bit;
      else bloomHi |= 1 << (bit - 32);
    }
    this.#bloom[2 * local] = bloomLo;
    this.#bloom[2 * local + 1] = bloomHi;
    if (compact) this.#appendCompact(local, n0, kinds.length, links.length);
    else if (this.#form === "adjacency") {
      if (n0 + kinds.length + 1 > this.#adjOff.length) {
        this.#adjOff = grown(this.#adjOff, (n) => new Uint32Array(n), Math.max(this.#adjOff.length * 2, n0 + kinds.length + 1));
      }
      if (this.#adjCount + 2 * links.length > this.#adj.length) {
        this.#adj = grown(this.#adj, (n) => new Uint16Array(n), Math.max(this.#adj.length * 2, this.#adjCount + 2 * links.length));
      }
      this.#adjCount = appendAdjacency(kinds.length, l0, l0 + links.length, this.#linkA, this.#linkB, this.#adjOff, n0, this.#adj, this.#adjCount);
    }
    this.#nodeCount = n0 + kinds.length;
    if (!compact) this.#linkCount = l0 + links.length;
    this.#nodeOff[local + 1] = this.#nodeCount;
    this.#linkOff[local + 1] = this.#linkCount;
    this.#chunkShapes++;
    this.#shapeCount++;
    if (key !== undefined) (this.#dedupe as Map<string, number>).set(key, sid);
    if (this.#chunkShapes === this.#perChunk) this.#sealChunk();
    return sid;
  }

  #appendCompact(local: number, n0: number, m: number, linkCount: number): void {
    if (m + 1 > this.#adjOff.length) this.#adjOff = new Uint32Array(Math.max(this.#adjOff.length * 2, m + 1));
    if (2 * linkCount > this.#adj.length) this.#adj = new Uint16Array(Math.max(this.#adj.length * 2, 2 * linkCount));
    if (n0 + m > this.#degree.length) this.#degree = grown(this.#degree, (n) => new Uint8Array(n), Math.max(this.#degree.length * 2, n0 + m));
    const off = this.#adjOff;
    const total = appendAdjacency(m, 0, linkCount, this.#linkA, this.#linkB, off, 0, this.#adj, 0);
    const list = this.#adj.subarray(0, total);
    if (m < WIDE_NODES) {
      const at = this.#narrowCount;
      if (at + total > this.#narrow.length) this.#narrow = grown(this.#narrow, (n) => new Uint8Array(n), Math.max(this.#narrow.length * 2, at + total));
      for (let i = 0; i < m; i++) this.#degree[n0 + i] = (off[i + 1] as number) - (off[i] as number);
      this.#narrow.set(list, at);
      this.#adjStart[local] = at;
      this.#narrowCount = at + total;
      return;
    }
    const at = this.#wideCount;
    if (at + m + total > this.#wide.length) this.#wide = grown(this.#wide, (n) => new Uint16Array(n), Math.max(this.#wide.length * 2, at + m + total));
    for (let i = 0; i < m; i++) {
      this.#degree[n0 + i] = 0;
      this.#wide[at + i] = (off[i + 1] as number) - (off[i] as number);
    }
    this.#wide.set(list, at + m);
    this.#adjStart[local] = at;
    this.#wideCount = at + m + total;
  }

  #sealChunk(): void {
    const count = this.#chunkShapes;
    if (count === 0) return;
    const s = this.#shared;
    const nodeOff = alloc(Uint32Array, count + 1, s);
    nodeOff.set(this.#nodeOff.subarray(0, count + 1));
    const nodeKind = alloc(Uint8Array, this.#nodeCount, s);
    nodeKind.set(this.#nodeKind.subarray(0, this.#nodeCount));
    const pairBloom = alloc(Uint32Array, count * 2, s);
    pairBloom.set(this.#bloom.subarray(0, count * 2));
    const first = this.#shapeCount - count;
    this.#chunkShapes = 0;
    if (this.#form === "compact") {
      const degree = alloc(Uint8Array, this.#nodeCount, s);
      degree.set(this.#degree.subarray(0, this.#nodeCount));
      const adjStart = alloc(Uint32Array, count, s);
      adjStart.set(this.#adjStart.subarray(0, count));
      const adj = alloc(Uint8Array, this.#narrowCount, s);
      adj.set(this.#narrow.subarray(0, this.#narrowCount));
      const wide = alloc(Uint16Array, this.#wideCount, s);
      wide.set(this.#wide.subarray(0, this.#wideCount));
      this.#chunks.push({ form: "compact", first, count, nodeOff, nodeKind, degree, adjStart, adj, wide, pairBloom });
      this.#nodeCount = 0;
      this.#narrowCount = 0;
      this.#wideCount = 0;
      return;
    }
    const linkOff = alloc(Uint32Array, count + 1, s);
    linkOff.set(this.#linkOff.subarray(0, count + 1));
    const linkA = alloc(Uint16Array, this.#linkCount, s);
    linkA.set(this.#linkA.subarray(0, this.#linkCount));
    const linkB = alloc(Uint16Array, this.#linkCount, s);
    linkB.set(this.#linkB.subarray(0, this.#linkCount));
    if (this.#form === "adjacency") {
      const adjOff = alloc(Uint32Array, this.#nodeCount + 1, s);
      adjOff.set(this.#adjOff.subarray(0, this.#nodeCount + 1));
      const adj = alloc(Uint16Array, this.#adjCount, s);
      adj.set(this.#adj.subarray(0, this.#adjCount));
      this.#chunks.push({ form: "links", first, count, nodeOff, nodeKind, linkOff, linkA, linkB, pairBloom, adjOff, adj });
    } else this.#chunks.push({ form: "links", first, count, nodeOff, nodeKind, linkOff, linkA, linkB, pairBloom });
    this.#nodeCount = 0;
    this.#linkCount = 0;
    this.#adjCount = 0;
  }

  finish(): Corpus {
    if (this.#finished) throw new Error("the corpus is already finished");
    this.#finished = true;
    this.#sealChunk();
    const n = this.#n;
    const s = this.#shared;
    const trim = <T extends { set(a: T): void; subarray(a: number, b: number): T }>(src: T, ctor: TypedCtor<T>): T => {
      const out = alloc(ctor, n, s);
      out.set(src.subarray(0, n));
      return out;
    };
    return {
      n,
      generation: crypto.randomUUID(),
      layoutDict: this.#layoutDict,
      layoutCode: trim(this.#layoutCode, Uint16Array),
      habitable: trim(this.#habitable, Uint8Array),
      floorAreaMm2: trim(this.#floorAreaMm2, Float64Array),
      dir8: trim(this.#dir8, Uint8Array),
      corner: trim(this.#corner, Uint8Array),
      topFloor: trim(this.#topFloor, Uint8Array),
      floor: trim(this.#floor, Int16Array),
      rentYen: trim(this.#rentYen, Uint32Array),
      walkMin: trim(this.#walkMin, Uint8Array),
      featLo: trim(this.#featLo, Uint32Array),
      featHi: trim(this.#featHi, Uint32Array),
      shapeOf: trim(this.#shapeOf, Uint32Array),
      shapes: new MemoryShapeStore(this.#shapeCount, this.#chunks),
    };
  }
}

function checkInt(v: number, lo: number, hi: number, name: string): number {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${name} ${v} is outside ${lo}..${hi}`);
  return v;
}

function tri(v: boolean | null): number {
  return v === null ? TRI_UNKNOWN : v ? 1 : 0;
}

function unTri(v: number): boolean | null {
  return v === TRI_UNKNOWN ? null : v === 1;
}

export function decode(c: Corpus, row: number): UnitRecord {
  const dir = c.dir8[row] as number;
  const floor = c.floor[row] as number;
  const rent = c.rentYen[row] as number;
  const walk = c.walkMin[row] as number;
  const lo = c.featLo[row] as number;
  const hi = c.featHi[row] as number;
  const features: string[] = [];
  for (let i = 0; i < FEATURES.length; i++) {
    const word = i < 32 ? lo : hi;
    if (((word >>> i % 32) & 1) === 1) features.push(FEATURES[i] as string);
  }
  const sid = c.shapeOf[row] as number;
  const chunk = chunkLookup(c.shapes)(sid);
  if (chunk.form === "compact") throw new Error("a compact shape store keeps no links to decode");
  const local = sid - chunk.first;
  const n0 = chunk.nodeOff[local] as number;
  const n1 = chunk.nodeOff[local + 1] as number;
  const kinds: string[] = [];
  for (let k = n0; k < n1; k++) kinds.push(NODE_KINDS[chunk.nodeKind[k] as number] as string);
  const links: [number, number][] = [];
  for (let l = chunk.linkOff[local] as number; l < (chunk.linkOff[local + 1] as number); l++) {
    links.push([chunk.linkA[l] as number, chunk.linkB[l] as number]);
  }
  return {
    id: row,
    layout: c.layoutDict[c.layoutCode[row] as number] ?? null,
    habitable: c.habitable[row] as number,
    floorAreaMm2: c.floorAreaMm2[row] as number,
    dir8: dir === UNKNOWN_U8 ? null : (DIR8[dir] as UnitRecord["dir8"]),
    corner: unTri(c.corner[row] as number),
    topFloor: unTri(c.topFloor[row] as number),
    floor: floor === UNKNOWN_I16 ? null : floor,
    rentYen: rent === UNKNOWN_U32 ? null : rent,
    walkMin: walk === UNKNOWN_U8 ? null : walk,
    features,
    shape: { kinds, links },
  };
}

interface Out {
  readonly T: Uint32Array;
  readonly U: Uint32Array;
}

type Node = Out &
  (
    | { readonly op: "and" | "or"; readonly kids: Node[]; readonly act: Uint32Array; readonly shapeCost: number }
    | { readonly op: "not"; readonly kid: Node; readonly shapeCost: number }
    | { readonly op: "const"; readonly value: boolean; readonly shapeCost: number }
    | { readonly op: "lut8"; readonly col: Uint8Array; readonly lut: Uint8Array; readonly shapeCost: number }
    | { readonly op: "lut16"; readonly col: Uint16Array; readonly lut: Uint8Array; readonly shapeCost: number }
    | {
        readonly op: "bits";
        readonly mode: "or" | "and" | "not";
        readonly sets: readonly Uint32Array[];
        readonly unk: Uint32Array | null;
        readonly shapeCost: number;
      }
    | {
        readonly op: "known";
        readonly col: ArrayLike<number>;
        readonly unk: number;
        readonly shapeCost: number;
      }
    | {
        readonly op: "range";
        readonly col: ArrayLike<number>;
        readonly unk: number;
        readonly min: number;
        readonly max: number;
        readonly sum: ColumnSummary | null;
        readonly known: Uint32Array | null;
        readonly needU: boolean;
        readonly shapeCost: number;
      }
    | {
        readonly op: "feat";
        readonly all: boolean;
        readonly lo: number;
        readonly hi: number;
        readonly shapeCost: number;
      }
    | {
        readonly op: "shape";
        readonly cs: CompiledShape;
        readonly memo: Uint8Array | null;
        readonly shapeCost: number;
      }
  );

interface Ctx {
  readonly c: Corpus;
  readonly ticker: Ticker;
  readonly lookup: (shapeId: number) => ShapeChunk;
  chunk: ShapeChunk | null;
  start: number;
  len: number;
  nw: number;
}

function newOut(): Out {
  return { T: new Uint32Array(WORDS), U: new Uint32Array(WORDS) };
}

function bits(out: Out, mode: "or" | "and" | "not", sets: readonly Uint32Array[], unk: Uint32Array | null = null): Node {
  return { ...out, op: "bits", mode, sets, unk, shapeCost: 0 };
}

interface Sources {
  readonly bm: ValueBitmaps | undefined;
  readonly sums: BlockSummaries | undefined;
  readonly facts: ShapeFacts | undefined;
}

function compile(p: Pred, c: Corpus, src: Sources, needU: boolean): Node {
  const out = newOut();
  const bm = src.bm;
  switch (p.op) {
    case "and":
    case "or": {
      const kids = p.of.map((k) => compile(k, c, src, needU));
      kids.sort((a, b) => a.shapeCost - b.shapeCost);
      return { ...out, op: p.op, kids, act: new Uint32Array(WORDS), shapeCost: Math.max(0, ...kids.map((k) => k.shapeCost)) };
    }
    case "not": {
      const kid = compile(p.of, c, src, true);
      return { ...out, op: "not", kid, shapeCost: kid.shapeCost };
    }
    case "known": {
      switch (p.field) {
        case "layout": {
          if (bm !== undefined) {
            const nil = c.layoutDict.indexOf(null);
            return nil < 0 ? bits(out, "and", []) : bits(out, "not", [bm.layout[nil] as Uint32Array]);
          }
          const lut = new Uint8Array(c.layoutDict.length);
          c.layoutDict.forEach((v, i) => (lut[i] = v === null ? 0 : 1));
          return { ...out, op: "lut16", col: c.layoutCode, lut, shapeCost: 0 };
        }
        case "dir8": {
          if (bm !== undefined) return bits(out, "not", [bm.dir8[UNKNOWN_DIR8] as Uint32Array]);
          const lut = new Uint8Array(256).fill(1);
          lut[UNKNOWN_U8] = 0;
          return { ...out, op: "lut8", col: c.dir8, lut, shapeCost: 0 };
        }
        case "corner":
        case "topFloor": {
          if (bm !== undefined) return bits(out, "not", [bm[p.field][TRI_UNKNOWN] as Uint32Array]);
          const lut = new Uint8Array(256);
          lut[0] = 1;
          lut[1] = 1;
          return { ...out, op: "lut8", col: p.field === "corner" ? c.corner : c.topFloor, lut, shapeCost: 0 };
        }
        case "floor":
        case "rentYen":
        case "walkMin": {
          if (bm !== undefined) return bits(out, "or", [bm.known[p.field]]);
          const { col, unk } = numColumn(c, p.field);
          return { ...out, op: "known", col, unk, shapeCost: 0 };
        }
      }
      break;
    }
    case "in": {
      if (p.field === "layout") {
        const want = new Set(p.values);
        if (bm !== undefined) {
          const nil = c.layoutDict.indexOf(null);
          const sets = c.layoutDict.flatMap((v, i) => (v !== null && want.has(v) ? [bm.layout[i] as Uint32Array] : []));
          return bits(out, "or", sets, nil < 0 ? null : (bm.layout[nil] as Uint32Array));
        }
        const lut = new Uint8Array(c.layoutDict.length);
        c.layoutDict.forEach((v, i) => (lut[i] = v === null ? 2 : want.has(v) ? 1 : 0));
        return { ...out, op: "lut16", col: c.layoutCode, lut, shapeCost: 0 };
      }
      if (bm !== undefined) {
        const wanted = new Set<number>();
        for (const v of p.values) {
          const d = DIR8_INDEX.get(v);
          if (d !== undefined) wanted.add(d);
        }
        return bits(out, "or", [...wanted].map((d) => bm.dir8[d] as Uint32Array), bm.dir8[UNKNOWN_DIR8] as Uint32Array);
      }
      const lut = new Uint8Array(256);
      lut[UNKNOWN_U8] = 2;
      for (const v of p.values) {
        const d = DIR8_INDEX.get(v);
        if (d !== undefined) lut[d] = 1;
      }
      return { ...out, op: "lut8", col: c.dir8, lut, shapeCost: 0 };
    }
    case "range": {
      const { col, unk } = numColumn(c, p.field);
      const known = bm !== undefined && (p.field === "floor" || p.field === "rentYen" || p.field === "walkMin") ? bm.known[p.field] : null;
      const sum = src.sums?.[p.field] ?? null;
      return { ...out, op: "range", col, unk, min: p.min ?? -Infinity, max: p.max ?? Infinity, sum, known, needU, shapeCost: 0 };
    }
    case "is": {
      if (bm !== undefined) {
        const maps = bm[p.field];
        return bits(out, "or", [maps[p.value ? TRI_TRUE : TRI_FALSE] as Uint32Array], maps[TRI_UNKNOWN] as Uint32Array);
      }
      const lut = new Uint8Array(256);
      lut[p.value ? 1 : 0] = 1;
      lut[TRI_UNKNOWN] = 2;
      return { ...out, op: "lut8", col: p.field === "corner" ? c.corner : c.topFloor, lut, shapeCost: 0 };
    }
    case "hasAll":
    case "hasAny": {
      let lo = 0;
      let hi = 0;
      let missing = false;
      for (const f of p.values) {
        const bit = FEATURE_INDEX.get(f);
        if (bit === undefined) missing = true;
        else if (bit < 32) lo |= 1 << bit;
        else hi |= 1 << (bit - 32);
      }
      if (p.op === "hasAll" && missing) return { ...out, op: "const", value: false, shapeCost: 0 };
      if (p.op === "hasAny" && lo === 0 && hi === 0) return { ...out, op: "const", value: false, shapeCost: 0 };
      if (bm !== undefined) {
        const sets: Uint32Array[] = [];
        for (let bit = 0; bit < 64; bit++) {
          if (((bit < 32 ? lo : hi) >>> bit % 32) & 1) sets.push(bm.features[bit] as Uint32Array);
        }
        return bits(out, p.op === "hasAll" ? "and" : "or", sets);
      }
      return { ...out, op: "feat", all: p.op === "hasAll", lo, hi, shapeCost: 0 };
    }
    case "shape": {
      const fact = src.facts?.byKey.get(factKey(p.pattern));
      if (fact !== undefined) return bits(out, "or", [fact.T], fact.U);
      const memo = c.shapes.count < c.n ? new Uint8Array(c.shapes.count) : null;
      return { ...out, op: "shape", cs: compileShape(p.pattern), memo, shapeCost: 1 };
    }
  }
  throw new Error("unreachable predicate");
}

function evalNode(n: Node, x: Ctx, alive: Uint32Array): void {
  const nw = x.nw;
  const T = n.T;
  const U = n.U;
  switch (n.op) {
    case "and": {
      const act = n.act;
      let any = 0;
      for (let w = 0; w < nw; w++) {
        const a = alive[w] as number;
        act[w] = a;
        T[w] = a;
        U[w] = 0;
        any |= a;
      }
      for (const kid of n.kids) {
        if (any === 0) break;
        evalNode(kid, x, act);
        any = 0;
        const kt = kid.T;
        const ku = kid.U;
        for (let w = 0; w < nw; w++) {
          const ta = T[w] as number;
          const ct = kt[w] as number;
          const t = ta & ct;
          const u = (ta | (U[w] as number)) & (ct | (ku[w] as number)) & ~t;
          T[w] = t;
          U[w] = u;
          act[w] = t | u;
          any |= t | u;
        }
      }
      return;
    }
    case "or": {
      const act = n.act;
      let any = 0;
      for (let w = 0; w < nw; w++) {
        const a = alive[w] as number;
        act[w] = a;
        T[w] = 0;
        U[w] = 0;
        any |= a;
      }
      for (const kid of n.kids) {
        if (any === 0) break;
        evalNode(kid, x, act);
        any = 0;
        const kt = kid.T;
        const ku = kid.U;
        for (let w = 0; w < nw; w++) {
          const t = (T[w] as number) | (kt[w] as number);
          const u = ((U[w] as number) | (ku[w] as number)) & ~t;
          T[w] = t;
          U[w] = u;
          const a = (alive[w] as number) & ~t;
          act[w] = a;
          any |= a;
        }
      }
      return;
    }
    case "not": {
      evalNode(n.kid, x, alive);
      const kt = n.kid.T;
      const ku = n.kid.U;
      for (let w = 0; w < nw; w++) {
        const a = alive[w] as number;
        const u = ku[w] as number;
        T[w] = ~((kt[w] as number) | u) & a;
        U[w] = u & a;
      }
      return;
    }
    case "const": {
      for (let w = 0; w < nw; w++) {
        T[w] = n.value ? (alive[w] as number) : 0;
        U[w] = 0;
      }
      return;
    }
    case "lut8":
      lutLeaf(n.col, n.lut, T, U, x);
      return;
    case "lut16":
      lutLeaf16(n.col, n.lut, T, U, x);
      return;
    case "bits":
      bitsLeaf(n, x);
      return;
    case "known": {
      const { col, unk } = n;
      const { start, len } = x;
      for (let w = 0; w < nw; w++) {
        const base = start + (w << 5);
        const m = Math.min(32, len - (w << 5));
        let t = 0;
        for (let b = 0; b < m; b++) t |= (col[base + b] !== unk ? 1 : 0) << b;
        T[w] = t;
        U[w] = 0;
      }
      return;
    }
    case "range": {
      if (n.sum !== null && summaryLeaf(n, x)) return;
      const { col, unk, min, max } = n;
      const { start, len } = x;
      for (let w = 0; w < nw; w++) {
        const base = start + (w << 5);
        const m = Math.min(32, len - (w << 5));
        let t = 0;
        let u = 0;
        for (let b = 0; b < m; b++) {
          const v = col[base + b] as number;
          if (v === unk) u |= 1 << b;
          else if (v >= min && v <= max) t |= 1 << b;
        }
        T[w] = t;
        U[w] = u;
      }
      return;
    }
    case "feat": {
      const { lo, hi, all } = n;
      const { start, len } = x;
      const flo = x.c.featLo;
      const fhi = x.c.featHi;
      for (let w = 0; w < nw; w++) {
        const base = start + (w << 5);
        const m = Math.min(32, len - (w << 5));
        let t = 0;
        for (let b = 0; b < m; b++) {
          const l = (flo[base + b] as number) & lo;
          const h = (fhi[base + b] as number) & hi;
          const ok = all ? l === lo && h === hi : (l | h) !== 0;
          t |= (ok ? 1 : 0) << b;
        }
        T[w] = t;
        U[w] = 0;
      }
      return;
    }
    case "shape":
      shapeLeaf(n, x, alive);
      return;
  }
}

function summaryLeaf(n: Node & { op: "range" }, x: Ctx): boolean {
  const sum = n.sum as ColumnSummary;
  const b = x.start / BLOCK;
  const lo = sum.min[b] as number;
  const hi = sum.max[b] as number;
  const unknown = sum.unknown[b] as number;
  const none = unknown === x.len || hi < n.min || lo > n.max;
  if (!none && !(n.min <= lo && hi <= n.max)) return false;
  const { T, U } = n;
  const nw = x.nw;
  const tail = (x.len & 31) === 0 ? 0xffffffff : (1 << (x.len & 31)) - 1;
  if (unknown === 0) U.fill(0, 0, nw);
  else if (unknown === x.len) {
    U.fill(0xffffffff, 0, nw);
    U[nw - 1] = tail;
  } else if (n.known !== null) {
    const g = x.start >>> 5;
    for (let w = 0; w < nw; w++) U[w] = ~(n.known[g + w] as number);
    U[nw - 1] = (U[nw - 1] as number) & tail;
  } else if (none && !n.needU) U.fill(0, 0, nw);
  else return false;
  if (none) T.fill(0, 0, nw);
  else {
    for (let w = 0; w < nw; w++) T[w] = ~(U[w] as number);
    T[nw - 1] = (T[nw - 1] as number) & tail;
  }
  return true;
}

function bitsLeaf(n: Node & { op: "bits" }, x: Ctx): void {
  const { T, U, sets, unk, mode } = n;
  const { nw, len } = x;
  const g = x.start >>> 5;
  const first = sets[0];
  if (first === undefined) {
    if (mode === "and") T.fill(0xffffffff, 0, nw);
    else T.fill(0, 0, nw);
  } else if (mode === "not") {
    for (let w = 0; w < nw; w++) T[w] = ~(first[g + w] as number);
  } else {
    T.set(first.subarray(g, g + nw));
    for (let k = 1; k < sets.length; k++) {
      const s = sets[k] as Uint32Array;
      if (mode === "or") for (let w = 0; w < nw; w++) T[w] = (T[w] as number) | (s[g + w] as number);
      else for (let w = 0; w < nw; w++) T[w] = (T[w] as number) & (s[g + w] as number);
    }
  }
  if ((len & 31) !== 0) T[nw - 1] = (T[nw - 1] as number) & ((1 << (len & 31)) - 1);
  if (unk === null) U.fill(0, 0, nw);
  else U.set(unk.subarray(g, g + nw));
}

function lutLeaf(col: Uint8Array, lut: Uint8Array, T: Uint32Array, U: Uint32Array, x: Ctx): void {
  const { start, len, nw } = x;
  for (let w = 0; w < nw; w++) {
    const base = start + (w << 5);
    const m = Math.min(32, len - (w << 5));
    let t = 0;
    let u = 0;
    for (let b = 0; b < m; b++) {
      const f = lut[col[base + b] as number] as number;
      t |= (f & 1) << b;
      u |= (f >> 1) << b;
    }
    T[w] = t;
    U[w] = u;
  }
}

function lutLeaf16(col: Uint16Array, lut: Uint8Array, T: Uint32Array, U: Uint32Array, x: Ctx): void {
  const { start, len, nw } = x;
  for (let w = 0; w < nw; w++) {
    const base = start + (w << 5);
    const m = Math.min(32, len - (w << 5));
    let t = 0;
    let u = 0;
    for (let b = 0; b < m; b++) {
      const f = lut[col[base + b] as number] as number;
      t |= (f & 1) << b;
      u |= (f >> 1) << b;
    }
    T[w] = t;
    U[w] = u;
  }
}

function shapeLeaf(n: Node & { op: "shape" }, x: Ctx, alive: Uint32Array): void {
  const { T, U, cs, memo } = n;
  const shapeOf = x.c.shapeOf;
  for (let w = 0; w < x.nw; w++) {
    let t = 0;
    let a = alive[w] as number;
    while (a !== 0) {
      const b = 31 - Math.clz32(a & -a);
      a &= a - 1;
      const sid = shapeOf[x.start + (w << 5) + b] as number;
      let res: boolean;
      if (memo !== null) {
        const m = memo[sid] as number;
        if (m === 0) {
          res = shapeAt(x, sid, cs);
          memo[sid] = res ? 2 : 1;
        } else res = m === 2;
      } else res = shapeAt(x, sid, cs);
      if (res) t |= 1 << b;
    }
    T[w] = t;
    U[w] = 0;
  }
}

function shapeAt(x: Ctx, sid: number, cs: CompiledShape): boolean {
  let ch = x.chunk;
  if (ch === null || sid < ch.first || sid >= ch.first + ch.count) ch = x.chunk = x.lookup(sid);
  return evalShape(ch, sid - ch.first, cs, x.ticker);
}

interface Collector {
  add(id: number): void;
  page(): number[];
}

export function sortKey(c: Corpus, orderBy: NonNullable<Query["orderBy"]>): (id: number) => number {
  const { col, unk } = numColumn(c, orderBy.field);
  const sign = orderBy.dir === "asc" ? 1 : -1;
  return (id) => {
    const v = col[id] as number;
    return v === unk ? Infinity : sign * v;
  };
}

function makeCollector(c: Corpus, q: Query): Collector {
  const offset = Math.max(0, q.offset);
  const limit = Math.max(0, q.limit);
  const end = offset + limit;
  if (q.orderBy === undefined) {
    const ids: number[] = [];
    let seen = 0;
    return {
      add(id) {
        if (seen >= offset && seen < end) ids.push(id);
        seen++;
      },
      page: () => ids,
    };
  }
  const keyOf = sortKey(c, q.orderBy);
  if (limit === 0) return { add() {}, page: () => [] };
  if (end <= HEAP_LIMIT) return new HeapCollector(keyOf, offset, end);
  return new SortCollector(keyOf, offset, end);
}

class HeapCollector implements Collector {
  readonly #keys: Float64Array;
  readonly #ids: Uint32Array;
  #size = 0;
  constructor(
    readonly keyOf: (id: number) => number,
    readonly offset: number,
    readonly k: number,
  ) {
    this.#keys = new Float64Array(k);
    this.#ids = new Uint32Array(k);
  }
  add(id: number): void {
    const key = this.keyOf(id);
    const keys = this.#keys;
    const ids = this.#ids;
    if (this.#size < this.k) {
      let i = this.#size++;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!this.#after(key, id, keys[p] as number, ids[p] as number)) break;
        keys[i] = keys[p] as number;
        ids[i] = ids[p] as number;
        i = p;
      }
      keys[i] = key;
      ids[i] = id;
      return;
    }
    if (!(key < (keys[0] as number))) return;
    let i = 0;
    const size = this.#size;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= size) break;
      if (child + 1 < size && this.#after(keys[child + 1] as number, ids[child + 1] as number, keys[child] as number, ids[child] as number)) {
        child++;
      }
      if (!this.#after(keys[child] as number, ids[child] as number, key, id)) break;
      keys[i] = keys[child] as number;
      ids[i] = ids[child] as number;
      i = child;
    }
    keys[i] = key;
    ids[i] = id;
  }
  #after(ka: number, ia: number, kb: number, ib: number): boolean {
    return ka > kb || (ka === kb && ia > ib);
  }
  page(): number[] {
    const order = Array.from({ length: this.#size }, (_, i) => i);
    const keys = this.#keys;
    const ids = this.#ids;
    order.sort((a, b) => cmp(keys[a] as number, ids[a] as number, keys[b] as number, ids[b] as number));
    return order.slice(this.offset, this.k).map((i) => ids[i] as number);
  }
}

class SortCollector implements Collector {
  #keys = new Float64Array(1024);
  #ids = new Uint32Array(1024);
  #size = 0;
  constructor(
    readonly keyOf: (id: number) => number,
    readonly offset: number,
    readonly end: number,
  ) {}
  add(id: number): void {
    if (this.#size === this.#keys.length) {
      this.#keys = grown(this.#keys, (n) => new Float64Array(n), this.#size * 2);
      this.#ids = grown(this.#ids, (n) => new Uint32Array(n), this.#size * 2);
    }
    this.#keys[this.#size] = this.keyOf(id);
    this.#ids[this.#size++] = id;
  }
  page(): number[] {
    const keys = this.#keys;
    const order = new Uint32Array(this.#size);
    for (let i = 0; i < order.length; i++) order[i] = i;
    order.sort((a, b) => cmp(keys[a] as number, a, keys[b] as number, b));
    const out: number[] = [];
    for (let i = this.offset; i < Math.min(this.end, order.length); i++) out.push(this.#ids[order[i] as number] as number);
    return out;
  }
}

function cmp(ka: number, ia: number, kb: number, ib: number): number {
  return ka < kb ? -1 : ka > kb ? 1 : ia - ib;
}

function sameDict(a: readonly (string | null)[], b: readonly (string | null)[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export interface RunOptions {
  readonly range?: { readonly start: number; readonly end: number };
  readonly bitmaps?: ValueBitmaps;
  readonly summaries?: BlockSummaries;
  readonly sorts?: SortIndexes;
  readonly facts?: ShapeFacts;
  readonly hitHash?: boolean;
}

export interface Evaluation {
  readonly count: number;
  readonly hitHash?: string;
}

export interface MatchBits {
  readonly T: Uint32Array;
  readonly U?: Uint32Array;
}

function rowSpan(c: Corpus, opts: RunOptions): { first: number; last: number } {
  const first = opts.range?.start ?? 0;
  if (!Number.isInteger(first) || first < 0 || first % BLOCK !== 0) throw new RangeError(`range start ${first} is not a multiple of ${BLOCK}`);
  return { first, last: Math.min(c.n, opts.range?.end ?? c.n) };
}

export function matchWords(n: number): number {
  return (n + 31) >>> 5;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

function scan(c: Corpus, where: Pred, ticker: Ticker, opts: RunOptions, out: MatchBits | null, collector: Collector | null): Evaluation {
  const { first, last } = rowSpan(c, opts);
  if (opts.bitmaps !== undefined && !sameDict(opts.bitmaps.layoutDict, c.layoutDict)) throw new Error("the bitmaps were built from a corpus with another layout dictionary");
  if (opts.facts !== undefined && (opts.facts.generation !== c.generation || opts.facts.n !== c.n)) throw new Error("the shape facts were built from another corpus generation");
  const outU = out?.U ?? null;
  const root = compile(where, c, { bm: opts.bitmaps, sums: opts.summaries, facts: opts.facts }, outU !== null);
  const x: Ctx = { c, ticker, lookup: chunkLookup(c.shapes), chunk: null, start: 0, len: 0, nw: 0 };
  const hasher = opts.hitHash === false ? null : new HitHasher();
  const full = new Uint32Array(WORDS);
  let count = 0;
  for (let start = first; start < last; start += BLOCK) {
    ticker.check();
    const len = Math.min(BLOCK, last - start);
    const nw = (len + 31) >>> 5;
    x.start = start;
    x.len = len;
    x.nw = nw;
    full.fill(0xffffffff, 0, nw);
    if ((len & 31) !== 0) full[nw - 1] = (1 << (len & 31)) - 1;
    evalNode(root, x, full);
    const T = root.T;
    const g = start >>> 5;
    for (let w = 0; w < nw; w++) {
      let m = (T[w] as number) & (full[w] as number);
      if (out !== null) out.T[g + w] = m;
      if (outU !== null) outU[g + w] = (root.U[w] as number) & (full[w] as number);
      count += popcount(m);
      if (hasher === null && collector === null) continue;
      while (m !== 0) {
        const id = start + (w << 5) + (31 - Math.clz32(m & -m));
        m &= m - 1;
        hasher?.add(id);
        collector?.add(id);
      }
    }
  }
  return hasher === null ? { count } : { count, hitHash: hasher.digest() };
}

export function evaluateInto(c: Corpus, q: Pick<Query, "id" | "where">, budget: Budget, out: MatchBits, opts: RunOptions = {}): Evaluation {
  return scan(c, q.where, new Ticker(q.id, budget.deadline), opts, out, null);
}

function bitsPage(bits: Uint32Array, first: number, last: number, offset: number, limit: number): number[] {
  const ids: number[] = [];
  let left = offset;
  for (let w = first >>> 5; w < matchWords(last); w++) {
    let m = bits[w] as number;
    if (m === 0) continue;
    const k = popcount(m);
    if (left >= k) {
      left -= k;
      continue;
    }
    while (m !== 0) {
      const id = (w << 5) + (31 - Math.clz32(m & -m));
      m &= m - 1;
      if (left > 0) left--;
      else if (ids.push(id) === limit) return ids;
    }
  }
  return ids;
}

function collectPage(c: Corpus, q: Query, bits: Uint32Array, first: number, last: number, ticker: Ticker): number[] {
  const collector = makeCollector(c, q);
  for (let w = first >>> 5; w < matchWords(last); w++) {
    if ((w & 0x7ff) === 0) ticker.check();
    let m = bits[w] as number;
    while (m !== 0) {
      collector.add((w << 5) + (31 - Math.clz32(m & -m)));
      m &= m - 1;
    }
  }
  return collector.page();
}

const WALK_STEPS_PER_SORT_COMPARE = 4;

export function walkSteps(n: number, count: number, end: number): number {
  return Math.min(n, (end * n) / count);
}

function collectSteps(count: number, end: number): number {
  return end <= HEAP_LIMIT ? count : WALK_STEPS_PER_SORT_COMPARE * count * Math.log2(count);
}

export type BitsPage = { readonly ids: number[] } | { readonly walk: SortIndex };

export function pageFromBits(c: Corpus, q: Query, bits: Uint32Array, count: number, sorts: SortIndexes, ticker: Ticker, first = 0, last = c.n): BitsPage {
  const offset = Math.max(0, q.offset);
  const limit = Math.max(0, q.limit);
  if (limit === 0 || offset >= count) return { ids: [] };
  if (q.orderBy === undefined) return { ids: bitsPage(bits, first, last, offset, limit) };
  const s = sorts[q.orderBy.field];
  if (s === undefined || walkSteps(c.n, count, offset + limit) > collectSteps(count, offset + limit)) return { ids: collectPage(c, q, bits, first, last, ticker) };
  return { walk: s };
}

export function runQuery(c: Corpus, q: Query, budget: Budget, opts: RunOptions = {}): QueryResult {
  const ticker = new Ticker(q.id, budget.deadline);
  if (opts.sorts === undefined) {
    const collector = makeCollector(c, q);
    const e = scan(c, q.where, ticker, opts, null, collector);
    return { ...e, ids: collector.page() };
  }
  const { first, last } = rowSpan(c, opts);
  const bits = new Uint32Array(matchWords(c.n));
  const e = scan(c, q.where, ticker, opts, { T: bits }, null);
  const page = pageFromBits(c, q, bits, e.count, opts.sorts, ticker, first, last);
  if ("ids" in page) return { ...e, ids: page.ids };
  const dir = (q.orderBy as NonNullable<Query["orderBy"]>).dir;
  const ids = walkParts(c, page.walk, logicalParts(c, page.walk, dir, 1), 0, Math.max(0, q.offset), q.limit, bits, ticker, Infinity) as number[];
  return { ...e, ids };
}
