import fs from "node:fs";
import { Worker } from "node:worker_threads";
import { CorpusBuilder, type IndexedShapeStore } from "./columnar.ts";
import { CELL_MM, generateLayout, type Layout, layoutShape } from "./gen-layout.ts";
import { DIR8, FEATURES, Rng, SPACE_GROUP, type Corpus, type ShapeChunk, type ShapeForm, type ShapeStore, type UnitRecord } from "./model.ts";
import type { SynthKnobs } from "./scenarios.ts";
import { openShapeStore, writeShapeStore, type FileShapeStore } from "./shape-file.ts";

export const BLOCK_IDS = 65_536;

export const FEATURE_RATE: Readonly<Record<string, number>> = {
  aircon: 0.8,
  separate_bath_toilet: 0.85,
  independent_vanity: 0.6,
  ventilation_24h: 0.9,
  indoor_washer_space: 0.7,
  tv_intercom: 0.7,
  auto_lock: 0.55,
  delivery_box: 0.5,
  bs_cs: 0.5,
  shoe_closet: 0.5,
  reheating: 0.5,
  bicycle_parking: 0.5,
  warm_water_toilet_seat: 0.45,
  wired_lan: 0.4,
  catv: 0.4,
  elevator: 0.4,
  indoor_drying: 0.35,
  bathroom_dryer: 0.35,
  ih_cooktop: 0.35,
  internet_free: 0.3,
  optical_outlet: 0.25,
  security_camera: 0.25,
  parking: 0.25,
  corner_unit: 0.25,
  walk_in_closet: 0.2,
  resident_manager: 0.2,
  face_to_face_kitchen: 0.15,
  motorcycle_parking: 0.15,
  garbage_station_24h: 0.15,
  floor_heating: 0.12,
  pantry: 0.1,
  dishwasher: 0.1,
  top_floor: 0.1,
  water_purifier: 0.08,
  eco_cute: 0.05,
  heater_panel: 0.05,
  loft: 0.03,
  walk_through_closet: 0.03,
  heater_ff: 0.03,
  attic_storage: 0.02,
  heater_wood_stove: 0.02,
  heater_pellet_stove: 0.02,
  heater_storage: 0.02,
};

const RATES: readonly number[] = FEATURES.map((f) => FEATURE_RATE[f] ?? 0.1);
const CELL_MM2 = CELL_MM * CELL_MM;
const NOT_FLOOR_AREA = new Set(["loft", "attic_storage", "void"]);
const SPREAD = 0.4;

interface Drawn {
  readonly shape: UnitRecord["shape"];
  readonly layout: string | null;
  readonly habitable: number;
  readonly areaMm2: number;
}

function mix(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x7f4a7c15) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

const blockRng = (seed: number, block: number): Rng => new Rng(mix(mix(seed, 0x51ed270b), block));
const POOL_BLOCK = -1;

function drawSpaces(k: SynthKnobs, rng: Rng): number {
  const z = Math.sqrt(-2 * Math.log(1 - rng.float())) * Math.cos(2 * Math.PI * rng.float());
  let spaces = Math.round(k.spacesMean * Math.exp(SPREAD * z - (SPREAD * SPREAD) / 2));
  spaces = Math.max(6, Math.min(k.spacesMax, spaces));
  const many = k.manySameKind;
  if (many !== undefined && rng.float() < many.share) spaces = Math.min(1000, Math.max(spaces, many.count + 8));
  return spaces;
}

function layoutCode(layout: Layout): { code: string | null; habitable: number } {
  let habitable = 0;
  let service = 0;
  let hasL = false;
  let hasD = false;
  let hasK = false;
  for (const s of layout.spaces) {
    const g = SPACE_GROUP[s.kind];
    if (g === "habitable") habitable++;
    else if (g === "service") service++;
    else if (g === "kitchen") {
      hasL ||= s.kind.includes("l");
      hasD ||= s.kind.includes("d");
      hasK ||= s.kind.includes("k");
    }
  }
  if (habitable === 0) return { code: null, habitable };
  const form = !hasK ? "R" : hasL ? "LDK" : hasD ? "DK" : "K";
  const extra = service === 0 ? "" : service === 1 ? "+S" : `+${service}S`;
  return { code: `${habitable}${form}${extra}`, habitable };
}

function drawLayout(k: SynthKnobs, rng: Rng): Drawn {
  const spaces = drawSpaces(k, rng);
  const layout = generateLayout(
    {
      spaces,
      habitableShare: 0.2 + 0.3 * rng.float(),
      extraDoorRate: k.extraDoorRate,
      unknownRate: k.unknownRate,
      ...(k.manySameKind !== undefined && spaces >= k.manySameKind.count + 8 ? { manySameKind: { kind: k.manySameKind.kind, count: k.manySameKind.count } } : {}),
    },
    rng,
  );
  let cells = 0;
  for (const s of layout.spaces) {
    const g = SPACE_GROUP[s.kind];
    if (g === "outdoor" || g === "common" || NOT_FLOOR_AREA.has(s.kind)) continue;
    cells += (s.x1 - s.x0) * (s.y1 - s.y0);
  }
  const { code, habitable } = layoutCode(layout);
  return { shape: layoutShape(layout), layout: code, habitable, areaMm2: cells * CELL_MM2 };
}

const pools = new Map<string, readonly Drawn[]>();

function poolOf(k: SynthKnobs): readonly Drawn[] | null {
  if (k.uniqueShapes) return null;
  const key = JSON.stringify([k.seed, k.poolSize, k.spacesMean, k.spacesMax, k.extraDoorRate, k.manySameKind]);
  let pool = pools.get(key);
  if (pool === undefined) {
    const rng = blockRng(k.seed, POOL_BLOCK);
    pool = Array.from({ length: k.poolSize }, () => drawLayout(k, rng));
    pools.set(key, pool);
  }
  return pool;
}

function drawRecord(k: SynthKnobs, rng: Rng, id: number, pool: readonly Drawn[] | null): UnitRecord {
  const d = pool === null ? drawLayout(k, rng) : (pool[rng.int(0, pool.length - 1)] as Drawn);
  const u = k.unknownRate;
  const unknown = (): boolean => rng.float() < u;
  const noLayout = unknown();
  const dir8 = rng.pick(DIR8);
  const noDir = unknown();
  const corner = rng.float() < 0.3;
  const noCorner = unknown();
  const topFloor = rng.float() < 0.1;
  const noTop = unknown();
  const floor = rng.int(1, 40);
  const noFloor = unknown();
  const perM2 = 1800 + rng.float() * 2700;
  const noRent = unknown();
  const walk = rng.int(0, 30);
  const noWalk = unknown();
  const features: string[] = [];
  for (let i = 0; i < RATES.length; i++) if (rng.float() < (RATES[i] as number)) features.push(FEATURES[i] as string);
  return {
    id,
    layout: noLayout ? null : d.layout,
    habitable: d.habitable,
    floorAreaMm2: d.areaMm2,
    dir8: noDir ? null : dir8,
    corner: noCorner ? null : corner,
    topFloor: noTop ? null : topFloor,
    floor: noFloor ? null : floor,
    rentYen: noRent ? null : Math.max(1000, Math.round((d.areaMm2 / 1_000_000) * perM2 / 1000) * 1000),
    walkMin: noWalk ? null : walk,
    features,
    shape: d.shape,
  };
}

function* blockRecords(k: SynthKnobs, block: number, from: number, to: number, idBase: number, pool: readonly Drawn[] | null): Generator<UnitRecord> {
  const rng = blockRng(k.seed, block);
  for (let i = 0; i < to; i++) {
    const r = drawRecord(k, rng, idBase + i, pool);
    if (i >= from) yield r;
  }
}

export function* synthesize(k: SynthKnobs, range: { readonly first: number; readonly count: number } = { first: 0, count: k.n }): Generator<UnitRecord> {
  const pool = poolOf(k);
  const end = Math.min(range.first + range.count, k.n);
  for (let id = range.first; id < end; ) {
    const block = Math.floor(id / BLOCK_IDS);
    const blockStart = block * BLOCK_IDS;
    const stop = Math.min(end, blockStart + BLOCK_IDS);
    yield* blockRecords(k, block, id - blockStart, stop - blockStart, blockStart, pool);
    id = stop;
  }
}

type Columns = Omit<Corpus, "n" | "shapes">;

export interface SynthTask {
  readonly task: "synth";
  readonly knobs: SynthKnobs;
  readonly firstBlock: number;
  readonly endBlock: number;
  readonly shared: boolean;
  readonly shapeFile: string | null;
  readonly form: ShapeForm;
}

export interface BlockMessage {
  readonly type: "block";
  readonly block: number;
  readonly rows: number;
  readonly columns: Columns;
  readonly chunk: ShapeChunk | null;
}

export interface DoneMessage {
  readonly type: "done";
  readonly shapeBytes: number;
}

const chunkArrays = (c: ShapeChunk): ArrayBufferView[] =>
  c.form === "compact"
    ? [c.nodeOff, c.nodeKind, c.degree, c.adjStart, c.adj, c.wide, c.pairBloom]
    : [c.nodeOff, c.nodeKind, c.linkOff, c.linkA, c.linkB, c.pairBloom, ...(c.adjOff === undefined || c.adj === undefined ? [] : [c.adjOff, c.adj])];

export const shapeStoreBytes = (store: ShapeStore): number => {
  let bytes = 0;
  for (const c of store.chunks()) for (const a of chunkArrays(c)) bytes += a.byteLength;
  return bytes;
};

const buffersOf = (columns: Columns, chunk: ShapeChunk | null): ArrayBuffer[] => {
  const arrays: ArrayBufferView[] = [
    columns.layoutCode,
    columns.habitable,
    columns.floorAreaMm2,
    columns.dir8,
    columns.corner,
    columns.topFloor,
    columns.floor,
    columns.rentYen,
    columns.walkMin,
    columns.featLo,
    columns.featHi,
    columns.shapeOf,
  ];
  if (chunk !== null) arrays.push(...chunkArrays(chunk));
  return arrays.map((a) => a.buffer as ArrayBuffer);
};

export function runSynthTask(task: SynthTask, post: (m: BlockMessage | DoneMessage, transfer: ArrayBuffer[]) => void): void {
  const { knobs: k, firstBlock, endBlock, shared, form } = task;
  const pool = poolOf(k);
  const poolIndex = pool === null ? null : new Map<UnitRecord["shape"], number>(pool.map((d, i) => [d.shape, i]));
  const rowsOf = (block: number): number => Math.min(BLOCK_IDS, k.n - block * BLOCK_IDS);
  const totalRows = (() => {
    let n = 0;
    for (let b = firstBlock; b < endBlock; b++) n += rowsOf(b);
    return n;
  })();
  let shapeBytes = 0;

  const produce = (block: number): ShapeChunk | null => {
    const rows = rowsOf(block);
    const builder = new CorpusBuilder({ shared, shapesPerChunk: BLOCK_IDS, form });
    const shapeIds = poolIndex === null ? null : new Uint32Array(rows);
    let i = 0;
    for (const r of blockRecords(k, block, 0, rows, 0, pool)) {
      if (shapeIds !== null) shapeIds[i] = poolIndex!.get(r.shape) as number;
      builder.append(r);
      i++;
    }
    const corpus = builder.finish();
    const { n: _n, shapes, ...columns } = corpus;
    const out: Columns = shapeIds === null ? columns : { ...columns, shapeOf: shapeIds };
    const chunk = shapeIds === null ? ([...shapes.chunks()][0] as ShapeChunk) : null;
    const forWire = chunk === null ? null : { ...chunk, first: block * BLOCK_IDS };
    if (chunk !== null && task.shapeFile === null) for (const a of chunkArrays(chunk)) shapeBytes += a.byteLength;
    const msg: BlockMessage = { type: "block", block, rows, columns: out, chunk: task.shapeFile === null ? forWire : null };
    post(msg, shared ? [] : buffersOf(out, task.shapeFile === null ? forWire : null));
    return forWire;
  };

  if (task.shapeFile !== null && pool === null) {
    const store: ShapeStore = {
      count: totalRows,
      *chunks() {
        for (let b = firstBlock; b < endBlock; b++) yield produce(b) as ShapeChunk;
      },
    };
    writeShapeStore(store, task.shapeFile);
    shapeBytes = fs.statSync(task.shapeFile).size;
  } else {
    for (let b = firstBlock; b < endBlock; b++) produce(b);
  }
  post({ type: "done", shapeBytes }, []);
}

class ChunkStore implements IndexedShapeStore {
  #last = 0;
  constructor(
    readonly count: number,
    readonly list: readonly ShapeChunk[],
  ) {}
  chunks(): Iterable<ShapeChunk> {
    return this.list;
  }
  chunkOf(shapeId: number): ShapeChunk {
    const h = this.list[this.#last];
    if (h !== undefined && shapeId >= h.first && shapeId < h.first + h.count) return h;
    let lo = 0;
    let hi = this.list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if ((this.list[mid] as ShapeChunk).first <= shapeId) lo = mid;
      else hi = mid - 1;
    }
    const found = this.list[lo];
    if (found === undefined || shapeId < found.first || shapeId >= found.first + found.count) throw new Error(`shape ${shapeId} is outside the store`);
    this.#last = lo;
    return found;
  }
}

class PartsStore implements IndexedShapeStore {
  constructor(
    readonly count: number,
    readonly starts: readonly number[],
    readonly parts: readonly FileShapeStore[],
  ) {}
  *chunks(): Iterable<ShapeChunk> {
    for (const p of this.parts) yield* p.chunks();
  }
  chunkOf(shapeId: number): ShapeChunk {
    let lo = 0;
    let hi = this.parts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if ((this.starts[mid] as number) <= shapeId) lo = mid;
      else hi = mid - 1;
    }
    return (this.parts[lo] as FileShapeStore).chunkOf(shapeId);
  }
}

export interface BuildOptions {
  readonly threads: number;
  readonly shared: boolean;
  readonly shapeFile?: string;
  readonly form?: ShapeForm;
  readonly onProgress?: (rows: number, total: number) => void;
}

export interface BuiltCorpus {
  readonly corpus: Corpus;
  readonly shapeBytes: number;
  readonly columnBytes: number;
  close(): void;
}

type TypedCtor<T> = { new (buffer: ArrayBufferLike): T; readonly BYTES_PER_ELEMENT: number };

function alloc<T>(ctor: TypedCtor<T>, length: number, shared: boolean): T {
  const bytes = length * ctor.BYTES_PER_ELEMENT;
  return new ctor(shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
}

const WORKER_URL = new URL("./harness-worker.ts", import.meta.url);
export const WORKER_EXEC_ARGV = ["--experimental-transform-types", "--disable-warning=ExperimentalWarning"];

function poolStore(pool: readonly Drawn[], shared: boolean, form: ShapeForm): ShapeStore {
  const builder = new CorpusBuilder({ shared, form });
  pool.forEach((d, id) =>
    builder.append({ id, layout: null, habitable: 0, floorAreaMm2: 0, dir8: null, corner: null, topFloor: null, floor: null, rentYen: null, walkMin: null, features: [], shape: d.shape }),
  );
  return builder.finish().shapes;
}

export async function buildCorpusParallel(k: SynthKnobs, opts: BuildOptions): Promise<BuiltCorpus> {
  const { n } = k;
  const blocks = Math.ceil(n / BLOCK_IDS);
  const pool = poolOf(k);
  const useFile = opts.shapeFile !== undefined && pool === null;
  const threads = Math.max(1, Math.min(opts.threads, blocks));
  const shared = opts.shared;
  const form = opts.form ?? "links";

  const layoutCode = alloc(Uint16Array, n, shared);
  const habitable = alloc(Uint8Array, n, shared);
  const floorAreaMm2 = alloc(Float64Array, n, shared);
  const dir8 = alloc(Uint8Array, n, shared);
  const corner = alloc(Uint8Array, n, shared);
  const topFloor = alloc(Uint8Array, n, shared);
  const floor = alloc(Int16Array, n, shared);
  const rentYen = alloc(Uint32Array, n, shared);
  const walkMin = alloc(Uint8Array, n, shared);
  const featLo = alloc(Uint32Array, n, shared);
  const featHi = alloc(Uint32Array, n, shared);
  const shapeOf = alloc(Uint32Array, n, shared);
  const layoutDict: (string | null)[] = [];
  const layoutIndex = new Map<string | null, number>();
  const chunks: ShapeChunk[] = [];
  let shapeBytes = 0;
  let done = 0;

  const absorb = (m: BlockMessage): void => {
    const start = m.block * BLOCK_IDS;
    const c = m.columns;
    const table = c.layoutDict.map((v) => {
      let code = layoutIndex.get(v);
      if (code === undefined) {
        code = layoutDict.length;
        if (code > 0xffff) throw new Error("too many distinct layouts");
        layoutDict.push(v);
        layoutIndex.set(v, code);
      }
      return code;
    });
    for (let i = 0; i < m.rows; i++) layoutCode[start + i] = table[c.layoutCode[i] as number] as number;
    habitable.set(c.habitable, start);
    floorAreaMm2.set(c.floorAreaMm2, start);
    dir8.set(c.dir8, start);
    corner.set(c.corner, start);
    topFloor.set(c.topFloor, start);
    floor.set(c.floor, start);
    rentYen.set(c.rentYen, start);
    walkMin.set(c.walkMin, start);
    featLo.set(c.featLo, start);
    featHi.set(c.featHi, start);
    const base = pool === null ? start : 0;
    for (let i = 0; i < m.rows; i++) shapeOf[start + i] = (c.shapeOf[i] as number) + base;
    if (m.chunk !== null) chunks.push(m.chunk);
    done += m.rows;
    opts.onProgress?.(done, n);
  };

  const workers: Worker[] = [];
  const ranges: { first: number; end: number }[] = [];
  const files: string[] = [];
  try {
    await Promise.all(
      Array.from({ length: threads }, (_, w) => {
        const first = Math.floor((w * blocks) / threads);
        const end = Math.floor(((w + 1) * blocks) / threads);
        ranges.push({ first, end });
        const shapeFile = useFile ? `${opts.shapeFile}.${w}` : null;
        if (shapeFile !== null) files.push(shapeFile);
        const task: SynthTask = { task: "synth", knobs: k, firstBlock: first, endBlock: end, shared, shapeFile, form };
        return new Promise<void>((resolve, reject) => {
          const worker = new Worker(WORKER_URL, { workerData: task, execArgv: WORKER_EXEC_ARGV });
          workers.push(worker);
          worker.on("message", (m: BlockMessage | DoneMessage) => {
            if (m.type === "block") absorb(m);
            else {
              shapeBytes += m.shapeBytes;
              resolve();
            }
          });
          worker.on("error", reject);
          worker.on("exit", (code) => reject(new Error(`synth worker ${w} exited with code ${code}`)));
        });
      }),
    );
  } catch (e) {
    await Promise.all(workers.map((w) => w.terminate()));
    throw e;
  }
  await Promise.all(workers.map((w) => w.terminate()));

  let store: IndexedShapeStore;
  let close = (): void => {};
  if (pool !== null) {
    store = poolStore(pool, shared, form) as IndexedShapeStore;
    shapeBytes = shapeStoreBytes(store);
  } else if (useFile) {
    const parts = files.map((f) => openShapeStore(f));
    store = new PartsStore(n, ranges.map((r) => r.first * BLOCK_IDS), parts);
    close = () => parts.forEach((p) => p.close());
  } else {
    chunks.sort((a, b) => a.first - b.first);
    store = new ChunkStore(n, chunks);
  }
  const corpus: Corpus = {
    n,
    generation: crypto.randomUUID(),
    layoutDict,
    layoutCode,
    habitable,
    floorAreaMm2,
    dir8,
    corner,
    topFloor,
    floor,
    rentYen,
    walkMin,
    featLo,
    featHi,
    shapeOf,
    shapes: store,
  };
  const columnBytes = [layoutCode, habitable, floorAreaMm2, dir8, corner, topFloor, floor, rentYen, walkMin, featLo, featHi, shapeOf].reduce((s, a) => s + a.byteLength, 0);
  return { corpus, shapeBytes, columnBytes, close };
}

export function buildCorpusSerial(k: SynthKnobs, opts: { readonly shared?: boolean; readonly shapeFile?: string; readonly form?: ShapeForm } = {}): BuiltCorpus {
  const builder = new CorpusBuilder({ shared: opts.shared ?? false, dedupeShapes: !k.uniqueShapes, form: opts.form ?? "links" });
  for (const r of synthesize(k)) builder.append(r);
  const built = builder.finish();
  const columnBytes = [built.layoutCode, built.habitable, built.floorAreaMm2, built.dir8, built.corner, built.topFloor, built.floor, built.rentYen, built.walkMin, built.featLo, built.featHi, built.shapeOf].reduce(
    (s, a) => s + a.byteLength,
    0,
  );
  if (opts.shapeFile === undefined) {
    return { corpus: built, shapeBytes: shapeStoreBytes(built.shapes), columnBytes, close: () => {} };
  }
  writeShapeStore(built.shapes, opts.shapeFile);
  const file = openShapeStore(opts.shapeFile);
  return { corpus: { ...built, shapes: file }, shapeBytes: fs.statSync(opts.shapeFile).size, columnBytes, close: () => file.close() };
}
