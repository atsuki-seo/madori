import { numColumn } from "./model.ts";
import type { Corpus, NumField, SortIndex, SortIndexes } from "./model.ts";
import type { Ticker } from "./shape.ts";

export const SORT_FIELDS: readonly NumField[] = ["habitable", "floorAreaMm2", "floor", "rentYen", "walkMin"];

export interface SortOptions {
  readonly shared?: boolean;
  readonly fields?: readonly NumField[];
}

export function buildSortIndexes(c: Corpus, opts: SortOptions = {}): SortIndexes {
  const out: Partial<Record<NumField, SortIndex>> = {};
  for (const field of opts.fields ?? SORT_FIELDS) out[field] = buildSortIndex(c, field, opts.shared ?? false);
  return out;
}

export function sortIndexBytes(s: SortIndexes): number {
  return Object.values(s).reduce((sum, x) => sum + (x?.perm.byteLength ?? 0), 0);
}

const f64 = new Float64Array(1);
const f64Words = new Uint32Array(f64.buffer);

export function buildSortIndex(c: Corpus, field: NumField, shared: boolean): SortIndex {
  const { col, unk } = numColumn(c, field);
  const n = c.n;
  let perm = new Uint32Array(n);
  let hi = new Uint32Array(n);
  let lo = new Uint32Array(n);
  let known = 0;
  for (let i = 0; i < n; i++) {
    perm[i] = i;
    const v = col[i] as number;
    if (v === unk) {
      hi[i] = 0xffffffff;
      lo[i] = 0xffffffff;
      continue;
    }
    known++;
    f64[0] = v + 0;
    const h = f64Words[1] as number;
    const l = f64Words[0] as number;
    if (h >>> 31 === 1) {
      hi[i] = ~h >>> 0;
      lo[i] = ~l >>> 0;
    } else {
      hi[i] = (h | 0x80000000) >>> 0;
      lo[i] = l;
    }
  }
  const hist = new Uint32Array(4 * 65536);
  for (let i = 0; i < n; i++) {
    const l = lo[i] as number;
    const h = hi[i] as number;
    hist[l & 0xffff]!++;
    hist[65536 + (l >>> 16)]!++;
    hist[131072 + (h & 0xffff)]!++;
    hist[196608 + (h >>> 16)]!++;
  }
  let perm2 = new Uint32Array(n);
  let hi2 = new Uint32Array(n);
  let lo2 = new Uint32Array(n);
  for (let d = 0; d < 4; d++) {
    const base = d * 65536;
    let constant = false;
    let sum = 0;
    for (let b = 0; b < 65536; b++) {
      const k = hist[base + b] as number;
      if (k === n) constant = true;
      hist[base + b] = sum;
      sum += k;
    }
    if (constant) continue;
    const word = d < 2 ? lo : hi;
    const shift = (d & 1) * 16;
    for (let i = 0; i < n; i++) {
      const at = hist[base + (((word[i] as number) >>> shift) & 0xffff)]!++;
      perm2[at] = perm[i] as number;
      hi2[at] = hi[i] as number;
      lo2[at] = lo[i] as number;
    }
    [perm, perm2] = [perm2, perm];
    [hi, hi2] = [hi2, hi];
    [lo, lo2] = [lo2, lo];
  }
  if (!shared) return { field, perm, known };
  const out = new Uint32Array(new SharedArrayBuffer(n * 4));
  out.set(perm);
  return { field, perm: out, known };
}

export interface Part {
  readonly start: number;
  readonly end: number;
  readonly runs: boolean;
}

function evenCuts(start: number, end: number, pieces: number): number[] {
  return Array.from({ length: pieces + 1 }, (_, i) => start + Math.floor(((end - start) * i) / pieces));
}

function forwardParts(start: number, end: number, pieces: number): Part[] {
  const cuts = evenCuts(start, end, Math.max(1, pieces));
  const parts: Part[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    if ((cuts[i] as number) < (cuts[i + 1] as number)) parts.push({ start: cuts[i] as number, end: cuts[i + 1] as number, runs: false });
  }
  return parts;
}

function valueAt(col: ArrayLike<number>, perm: Uint32Array): (p: number) => number {
  return (p) => col[perm[p] as number] as number;
}

function runStart(value: (p: number) => number, p: number, floor: number): number {
  const v = value(p);
  let step = 1;
  let q = p;
  while (q - step >= floor && value(q - step) === v) {
    q -= step;
    step *= 2;
  }
  let a = Math.max(floor, q - step);
  let b = q;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (value(mid) === v) b = mid;
    else a = mid + 1;
  }
  return a;
}

function runEnd(value: (p: number) => number, p: number, ceil: number): number {
  const v = value(p);
  let step = 1;
  let q = p;
  while (q + step < ceil && value(q + step) === v) {
    q += step;
    step *= 2;
  }
  let a = q + 1;
  let b = Math.min(ceil, q + step);
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (value(mid) === v) a = mid + 1;
    else b = mid;
  }
  return a;
}

export function logicalParts(c: Corpus, s: SortIndex, dir: "asc" | "desc", pieces: number): Part[] {
  const n = c.n;
  if (dir === "asc") return forwardParts(0, n, pieces);
  const k = s.known;
  const value = valueAt(numColumn(c, s.field).col, s.perm);
  const cuts = new Set<number>([0, k]);
  for (const b of evenCuts(0, k, Math.max(1, pieces))) {
    cuts.add(b);
    if (b > 0 && b < k && value(b - 1) === value(b)) {
      cuts.add(runStart(value, b, 0));
      cuts.add(runEnd(value, b, k));
    }
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const known: Part[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const start = sorted[i] as number;
    const end = sorted[i + 1] as number;
    if (start < end) known.push({ start, end, runs: value(start) !== value(end - 1) });
  }
  known.sort((a, b) => value(b.start) - value(a.start) || a.start - b.start);
  return [...known, ...(k < n ? forwardParts(k, n, Math.ceil((pieces * (n - k)) / n)) : [])];
}

export function countParts(perm: Uint32Array, bits: Uint32Array, parts: readonly Part[], ticker: Ticker): number[] {
  return parts.map(({ start, end }) => {
    let count = 0;
    for (let p = start; p < end; p++) {
      if ((p & 0xffff) === 0) ticker.check();
      const row = perm[p] as number;
      count += ((bits[row >>> 5] as number) >>> (row & 31)) & 1;
    }
    return count;
  });
}

export function walkParts(
  c: Corpus,
  s: SortIndex,
  parts: readonly Part[],
  from: number,
  skip: number,
  limit: number,
  bits: Uint32Array,
  ticker: Ticker,
  cap: number,
): number[] | null {
  const perm = s.perm;
  const value = valueAt(numColumn(c, s.field).col, perm);
  const ids: number[] = [];
  let left = skip;
  let read = 0;
  const visit = (a: number, b: number): "more" | "done" | "capped" => {
    for (let p = a; p < b; p++) {
      if ((p & 0xffff) === 0) {
        ticker.check();
        if (read + (p - a) > cap) return "capped";
      }
      const row = perm[p] as number;
      if ((((bits[row >>> 5] as number) >>> (row & 31)) & 1) === 0) continue;
      if (left > 0) left--;
      else if (ids.push(row) === limit) return "done";
    }
    read += b - a;
    return read > cap ? "capped" : "more";
  };
  for (let i = from; i < parts.length; i++) {
    const part = parts[i] as Part;
    let state: "more" | "done" | "capped" = "more";
    if (!part.runs) state = visit(part.start, part.end);
    else {
      for (let p = part.end; p > part.start && state === "more"; ) {
        const first = runStart(value, p - 1, part.start);
        state = visit(first, p);
        p = first;
      }
    }
    if (state === "done") return ids;
    if (state === "capped") return null;
  }
  return ids;
}
