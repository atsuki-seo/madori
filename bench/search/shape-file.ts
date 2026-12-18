import fs from "node:fs";
import type { ShapeChunk, ShapeStore } from "./model.ts";
import type { IndexedShapeStore } from "./columnar.ts";

const MAGIC = 0x5048534d;
const VERSION = 1;
const HEAD_BYTES = 8;
const ENTRY_BYTES = 24;
const TRAILER_BYTES = 40;

const pad4 = (n: number): number => (n + 3) & ~3;

interface Layout {
  readonly nodeKind: number;
  readonly linkOff: number;
  readonly linkA: number;
  readonly linkB: number;
  readonly bloom: number;
  readonly total: number;
}

function layout(count: number, nodes: number, links: number): Layout {
  const nodeKind = (count + 1) * 4;
  const linkOff = nodeKind + pad4(nodes);
  const linkA = linkOff + (count + 1) * 4;
  const linkB = linkA + pad4(links * 2);
  const bloom = linkB + pad4(links * 2);
  return { nodeKind, linkOff, linkA, linkB, bloom, total: bloom + count * 8 };
}

interface Entry {
  readonly offset: number;
  readonly first: number;
  readonly count: number;
  readonly nodes: number;
  readonly links: number;
}

function writeAll(fd: number, buf: Uint8Array, position: number): void {
  let done = 0;
  while (done < buf.length) done += fs.writeSync(fd, buf, done, buf.length - done, position + done);
}

function readAll(fd: number, buf: Uint8Array, length: number, position: number): void {
  let done = 0;
  while (done < length) {
    const got = fs.readSync(fd, buf, done, length - done, position + done);
    if (got === 0) throw new Error("unexpected end of shape file");
    done += got;
  }
}

export function writeShapeStore(store: ShapeStore, path: string): void {
  const fd = fs.openSync(path, "w");
  try {
    const head = new DataView(new ArrayBuffer(HEAD_BYTES));
    head.setUint32(0, MAGIC, true);
    head.setUint32(4, VERSION, true);
    writeAll(fd, new Uint8Array(head.buffer), 0);
    let position = HEAD_BYTES;
    const entries: Entry[] = [];
    let maxCount = 0;
    let maxNodes = 0;
    let maxLinks = 0;
    for (const chunk of store.chunks()) {
      const count = chunk.count;
      const nodes = chunk.nodeOff[count] as number;
      const links = chunk.linkOff[count] as number;
      const l = layout(count, nodes, links);
      const body = new ArrayBuffer(l.total);
      new Uint32Array(body, 0, count + 1).set(chunk.nodeOff.subarray(0, count + 1));
      new Uint8Array(body, l.nodeKind, nodes).set(chunk.nodeKind.subarray(0, nodes));
      new Uint32Array(body, l.linkOff, count + 1).set(chunk.linkOff.subarray(0, count + 1));
      new Uint16Array(body, l.linkA, links).set(chunk.linkA.subarray(0, links));
      new Uint16Array(body, l.linkB, links).set(chunk.linkB.subarray(0, links));
      new Uint32Array(body, l.bloom, count * 2).set(chunk.pairBloom.subarray(0, count * 2));
      writeAll(fd, new Uint8Array(body), position);
      entries.push({ offset: position, first: chunk.first, count, nodes, links });
      position += l.total;
      maxCount = Math.max(maxCount, count);
      maxNodes = Math.max(maxNodes, nodes);
      maxLinks = Math.max(maxLinks, links);
    }
    const tail = new DataView(new ArrayBuffer(entries.length * ENTRY_BYTES + TRAILER_BYTES));
    entries.forEach((e, i) => {
      const o = i * ENTRY_BYTES;
      tail.setFloat64(o, e.offset, true);
      tail.setUint32(o + 8, e.first, true);
      tail.setUint32(o + 12, e.count, true);
      tail.setUint32(o + 16, e.nodes, true);
      tail.setUint32(o + 20, e.links, true);
    });
    const t = entries.length * ENTRY_BYTES;
    tail.setFloat64(t, position, true);
    tail.setUint32(t + 8, entries.length, true);
    tail.setUint32(t + 12, store.count, true);
    tail.setUint32(t + 16, maxCount, true);
    tail.setUint32(t + 20, maxNodes, true);
    tail.setUint32(t + 24, maxLinks, true);
    tail.setUint32(t + 28, VERSION, true);
    tail.setUint32(t + 32, MAGIC, true);
    writeAll(fd, new Uint8Array(tail.buffer), position);
  } finally {
    fs.closeSync(fd);
  }
}

export interface FileShapeStore extends IndexedShapeStore {
  close(): void;
}

class Reader {
  readonly buf: ArrayBuffer;
  readonly bytes: Uint8Array;
  loaded = -1;
  chunk: ShapeChunk | null = null;
  constructor(size: number) {
    this.buf = new ArrayBuffer(size);
    this.bytes = new Uint8Array(this.buf);
  }
}

class FileStore implements FileShapeStore {
  readonly count: number;
  readonly #fd: number;
  readonly #entries: Entry[] = [];
  readonly #stream: Reader;
  readonly #random: Reader;

  constructor(path: string) {
    this.#fd = fs.openSync(path, "r");
    try {
      const size = fs.fstatSync(this.#fd).size;
      const head = new Uint8Array(HEAD_BYTES);
      readAll(this.#fd, head, HEAD_BYTES, 0);
      const hv = new DataView(head.buffer);
      if (hv.getUint32(0, true) !== MAGIC || hv.getUint32(4, true) !== VERSION) throw new Error(`${path} is not a shape store`);
      const trailer = new Uint8Array(TRAILER_BYTES);
      readAll(this.#fd, trailer, TRAILER_BYTES, size - TRAILER_BYTES);
      const tv = new DataView(trailer.buffer);
      if (tv.getUint32(32, true) !== MAGIC) throw new Error(`${path} is truncated`);
      const dirOffset = tv.getFloat64(0, true);
      const chunkCount = tv.getUint32(8, true);
      this.count = tv.getUint32(12, true);
      const dir = new Uint8Array(chunkCount * ENTRY_BYTES);
      readAll(this.#fd, dir, dir.length, dirOffset);
      const dv = new DataView(dir.buffer);
      for (let i = 0; i < chunkCount; i++) {
        const o = i * ENTRY_BYTES;
        this.#entries.push({
          offset: dv.getFloat64(o, true),
          first: dv.getUint32(o + 8, true),
          count: dv.getUint32(o + 12, true),
          nodes: dv.getUint32(o + 16, true),
          links: dv.getUint32(o + 20, true),
        });
      }
      const maxBytes = layout(tv.getUint32(16, true), tv.getUint32(20, true), tv.getUint32(24, true)).total;
      this.#stream = new Reader(maxBytes);
      this.#random = new Reader(maxBytes);
    } catch (e) {
      fs.closeSync(this.#fd);
      throw e;
    }
  }

  #load(index: number, reader: Reader): ShapeChunk {
    if (reader.loaded === index && reader.chunk !== null) return reader.chunk;
    const e = this.#entries[index] as Entry;
    const l = layout(e.count, e.nodes, e.links);
    readAll(this.#fd, reader.bytes, l.total, e.offset);
    const chunk: ShapeChunk = {
      first: e.first,
      count: e.count,
      nodeOff: new Uint32Array(reader.buf, 0, e.count + 1),
      nodeKind: new Uint8Array(reader.buf, l.nodeKind, e.nodes),
      linkOff: new Uint32Array(reader.buf, l.linkOff, e.count + 1),
      linkA: new Uint16Array(reader.buf, l.linkA, e.links),
      linkB: new Uint16Array(reader.buf, l.linkB, e.links),
      pairBloom: new Uint32Array(reader.buf, l.bloom, e.count * 2),
    };
    reader.loaded = index;
    reader.chunk = chunk;
    return chunk;
  }

  *chunks(): Iterable<ShapeChunk> {
    for (let i = 0; i < this.#entries.length; i++) yield this.#load(i, this.#stream);
  }

  chunkOf(shapeId: number): ShapeChunk {
    const entries = this.#entries;
    const hint = this.#random.loaded;
    const h = entries[hint];
    if (h !== undefined && shapeId >= h.first && shapeId < h.first + h.count) return this.#load(hint, this.#random);
    let lo = 0;
    let hi = entries.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if ((entries[mid] as Entry).first <= shapeId) lo = mid;
      else hi = mid - 1;
    }
    const found = entries[lo];
    if (found === undefined || shapeId < found.first || shapeId >= found.first + found.count) {
      throw new Error(`shape ${shapeId} is outside the store`);
    }
    return this.#load(lo, this.#random);
  }

  close(): void {
    fs.closeSync(this.#fd);
  }
}

export function openShapeStore(path: string): FileShapeStore {
  return new FileStore(path);
}
