import { BudgetExceeded, NODE_KINDS, WIDE_NODES, pairBit } from "./model.ts";
import type { LinkChunk, ShapeChunk, ShapePattern } from "./model.ts";

export class Ticker {
  steps = 0;
  constructor(
    readonly queryId: string,
    readonly deadline: number,
  ) {}
  tick(): void {
    if ((this.steps++ & 0xffff) === 0) this.check();
  }
  check(): void {
    if (performance.now() > this.deadline) throw new BudgetExceeded(this.queryId);
  }
}

export type CompiledShape =
  | {
      readonly kind: "noLink";
      readonly from: Uint8Array;
      readonly to: Uint8Array;
      readonly maskLo: number;
      readonly maskHi: number;
    }
  | {
      readonly kind: "reachAvoiding";
      readonly targets: Uint8Array;
      readonly avoid: Uint8Array;
    }
  | { readonly kind: "cycle" }
  | { readonly kind: "clique"; readonly of: number; readonly size: number };

const KIND_INDEX = new Map<string, number>(NODE_KINDS.map((k, i) => [k, i]));

function kindSet(names: readonly string[]): Uint8Array {
  const set = new Uint8Array(NODE_KINDS.length);
  for (const name of names) {
    const i = KIND_INDEX.get(name);
    if (i !== undefined) set[i] = 1;
  }
  return set;
}

export function compileShape(p: ShapePattern): CompiledShape {
  switch (p.kind) {
    case "noLink": {
      const from = kindSet(p.from);
      const to = kindSet(p.to);
      let maskLo = 0;
      let maskHi = 0;
      for (let a = 0; a < from.length; a++) {
        if (from[a] === 0) continue;
        for (let b = 0; b < to.length; b++) {
          if (to[b] === 0) continue;
          const bit = pairBit(a, b);
          if (bit < 32) maskLo |= 1 << bit;
          else maskHi |= 1 << (bit - 32);
        }
      }
      return { kind: "noLink", from, to, maskLo, maskHi };
    }
    case "reachAvoiding":
      return { kind: "reachAvoiding", targets: kindSet(p.targets), avoid: kindSet(p.avoid) };
    case "cycle":
      return { kind: "cycle" };
    case "clique":
      return { kind: "clique", of: KIND_INDEX.get(p.of) ?? -1, size: p.size };
  }
}

const sortedSet = (xs: readonly string[]): string[] => [...new Set(xs)].sort();

export function factKey(p: ShapePattern): string {
  switch (p.kind) {
    case "noLink": {
      const a = sortedSet(p.from);
      const b = sortedSet(p.to);
      const swap = JSON.stringify(a) > JSON.stringify(b);
      return JSON.stringify({ kind: p.kind, from: swap ? b : a, to: swap ? a : b });
    }
    case "reachAvoiding":
      return JSON.stringify({ kind: p.kind, targets: sortedSet(p.targets), avoid: sortedSet(p.avoid) });
    case "cycle":
      return JSON.stringify({ kind: p.kind });
    case "clique":
      return JSON.stringify({ kind: p.kind, of: p.of, size: p.size });
  }
}

let adjOff = new Uint32Array(256);
let adj = new Uint16Array(1024);
let queue = new Uint16Array(256);
let state = new Uint8Array(256);
let parent = new Uint16Array(256);
let pairKeys = new Uint32Array(1024);
let cliqueMap = new Int32Array(256);
let cliqueCand = new Uint16Array(256);
let cliqueRows = new Uint32Array(1024);
let cliqueLevels = new Uint32Array(1024);

function growNodes(m: number): void {
  if (adjOff.length > m + 1) return;
  const cap = Math.max(m + 2, adjOff.length * 2);
  adjOff = new Uint32Array(cap);
  queue = new Uint16Array(cap);
  state = new Uint8Array(cap);
  parent = new Uint16Array(cap);
  cliqueMap = new Int32Array(cap);
  cliqueCand = new Uint16Array(cap);
}

function growLinks(l: number): void {
  if (adj.length >= 2 * l) return;
  const cap = Math.max(2 * l, adj.length * 2);
  adj = new Uint16Array(cap);
  pairKeys = new Uint32Array(cap);
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}

interface Neighbours {
  offs: Uint32Array;
  list: Uint8Array | Uint16Array;
  ob: number;
}

const nb: Neighbours = { offs: adjOff, list: adj, ob: 0 };

function neighboursOf(chunk: ShapeChunk, local: number, n0: number, m: number): Neighbours {
  growNodes(m);
  if (chunk.form === "compact") {
    const a0 = chunk.adjStart[local] as number;
    let p: number;
    if (m < WIDE_NODES) {
      const deg = chunk.degree;
      p = a0;
      for (let i = 0; i < m; i++) {
        adjOff[i] = p;
        p += deg[n0 + i] as number;
      }
      nb.list = chunk.adj;
    } else {
      const wide = chunk.wide;
      p = a0 + m;
      for (let i = 0; i < m; i++) {
        adjOff[i] = p;
        p += wide[a0 + i] as number;
      }
      nb.list = wide;
    }
    adjOff[m] = p;
    nb.offs = adjOff;
    nb.ob = 0;
  } else if (chunk.adjOff !== undefined && chunk.adj !== undefined) {
    nb.offs = chunk.adjOff;
    nb.list = chunk.adj;
    nb.ob = n0;
  } else {
    const l0 = chunk.linkOff[local] as number;
    const l1 = chunk.linkOff[local + 1] as number;
    growLinks(l1 - l0);
    buildAdjacency(chunk.linkA, chunk.linkB, m, l0, l1);
    nb.offs = adjOff;
    nb.list = adj;
    nb.ob = 0;
  }
  return nb;
}

export function evalShape(chunk: ShapeChunk, local: number, cs: CompiledShape, ticker: Ticker): boolean {
  const n0 = chunk.nodeOff[local] as number;
  const m = (chunk.nodeOff[local + 1] as number) - n0;
  const kinds = chunk.nodeKind;
  const links = chunk.form === "links" && chunk.adjOff === undefined ? chunk : null;
  ticker.tick();
  switch (cs.kind) {
    case "noLink": {
      const lo = chunk.pairBloom[2 * local] as number;
      const hi = chunk.pairBloom[2 * local + 1] as number;
      if (((lo & cs.maskLo) | (hi & cs.maskHi)) === 0) return true;
      const { from, to } = cs;
      if (links !== null) {
        const { linkA, linkB } = links;
        const l1 = links.linkOff[local + 1] as number;
        for (let l = links.linkOff[local] as number; l < l1; l++) {
          ticker.tick();
          const ka = kinds[n0 + (linkA[l] as number)] as number;
          const kb = kinds[n0 + (linkB[l] as number)] as number;
          if ((from[ka] === 1 && to[kb] === 1) || (from[kb] === 1 && to[ka] === 1)) return false;
        }
        return true;
      }
      if (chunk.form === "compact" && m < WIDE_NODES) {
        const deg = chunk.degree;
        const list = chunk.adj;
        let p = chunk.adjStart[local] as number;
        for (let i = 0; i < m; i++) {
          const end = p + (deg[n0 + i] as number);
          if (from[kinds[n0 + i] as number] === 1) {
            ticker.tick();
            for (let e = p; e < end; e++) {
              ticker.tick();
              if (to[kinds[n0 + (list[e] as number)] as number] === 1) return false;
            }
          }
          p = end;
        }
        return true;
      }
      const { offs, list, ob } = neighboursOf(chunk, local, n0, m);
      for (let i = 0; i < m; i++) {
        if (from[kinds[n0 + i] as number] !== 1) continue;
        ticker.tick();
        const end = offs[ob + i + 1] as number;
        for (let e = offs[ob + i] as number; e < end; e++) {
          ticker.tick();
          if (to[kinds[n0 + (list[e] as number)] as number] === 1) return false;
        }
      }
      return true;
    }
    case "reachAvoiding": {
      const { targets, avoid } = cs;
      let want = 0;
      for (let i = 0; i < m; i++) if (targets[kinds[n0 + i] as number] === 1) want++;
      if (want === 0) return false;
      const { offs, list, ob } = neighboursOf(chunk, local, n0, m);
      state.fill(0, 0, m);
      let hits = 0;
      if (targets[kinds[n0] as number] === 1) {
        state[0] = 2;
        hits = 1;
        if (hits === want) return true;
      }
      state[0] = (state[0] as number) | 1;
      let head = 0;
      let tail = 0;
      queue[tail++] = 0;
      while (head < tail) {
        const v = queue[head++] as number;
        const end = offs[ob + v + 1] as number;
        for (let e = offs[ob + v] as number; e < end; e++) {
          ticker.tick();
          const w = list[e] as number;
          const kw = kinds[n0 + w] as number;
          const sw = state[w] as number;
          if (targets[kw] === 1) {
            if ((sw & 2) === 0) {
              state[w] = sw | 2;
              if (++hits === want) return true;
            }
          } else if (avoid[kw] === 0 && (sw & 1) === 0) {
            state[w] = sw | 1;
            queue[tail++] = w;
          }
        }
      }
      return false;
    }
    case "cycle": {
      if (links === null) {
        const { offs, list, ob } = neighboursOf(chunk, local, n0, m);
        return hasCycle(offs, list, ob, m, ticker);
      }
      growNodes(m);
      const l0 = links.linkOff[local] as number;
      const l1 = links.linkOff[local + 1] as number;
      growLinks(l1 - l0);
      const { linkA, linkB } = links;
      let k = 0;
      for (let l = l0; l < l1; l++) {
        const a = linkA[l] as number;
        const b = linkB[l] as number;
        if (a === 0 || b === 0) continue;
        if (a === b) return true;
        pairKeys[k++] = a < b ? a * 65536 + b : b * 65536 + a;
      }
      if (k < 3) return false;
      sortKeys(k);
      for (let i = 0; i < m; i++) parent[i] = i;
      let prev = -1;
      for (let i = 0; i < k; i++) {
        ticker.tick();
        const key = pairKeys[i] as number;
        if (key === prev) continue;
        prev = key;
        const ra = find(Math.floor(key / 65536));
        const rb = find(key % 65536);
        if (ra === rb) return true;
        parent[ra] = rb;
      }
      return false;
    }
    case "clique":
      return hasClique(chunk, local, links, n0, m, cs.of, cs.size, ticker);
  }
}

function buildAdjacency(linkA: Uint16Array, linkB: Uint16Array, m: number, l0: number, l1: number): void {
  adjOff.fill(0, 0, m + 1);
  for (let l = l0; l < l1; l++) {
    adjOff[(linkA[l] as number) + 1]!++;
    adjOff[(linkB[l] as number) + 1]!++;
  }
  for (let i = 0; i < m; i++) adjOff[i + 1]! += adjOff[i] as number;
  for (let l = l0; l < l1; l++) {
    const a = linkA[l] as number;
    const b = linkB[l] as number;
    adj[adjOff[a]!++] = b;
    adj[adjOff[b]!++] = a;
  }
  for (let i = m; i > 0; i--) adjOff[i] = adjOff[i - 1] as number;
  adjOff[0] = 0;
}

export function appendAdjacency(
  m: number,
  l0: number,
  l1: number,
  linkA: Uint16Array,
  linkB: Uint16Array,
  offOut: Uint32Array,
  n0: number,
  adjOut: Uint16Array,
  a0: number,
): number {
  growNodes(m);
  growLinks(l1 - l0);
  buildAdjacency(linkA, linkB, m, l0, l1);
  let w = a0;
  for (let i = 0; i < m; i++) {
    offOut[n0 + i] = w;
    const s = adjOff[i] as number;
    const e = adjOff[i + 1] as number;
    if (e - s > 16) adj.subarray(s, e).sort();
    else {
      for (let x = s + 1; x < e; x++) {
        const v = adj[x] as number;
        let j = x - 1;
        while (j >= s && (adj[j] as number) > v) {
          adj[j + 1] = adj[j] as number;
          j--;
        }
        adj[j + 1] = v;
      }
    }
    let prev = -1;
    for (let x = s; x < e; x++) {
      const v = adj[x] as number;
      if (v === prev) continue;
      prev = v;
      adjOut[w++] = v;
    }
  }
  offOut[n0 + m] = w;
  return w;
}

function hasCycle(offs: Uint32Array, list: Uint8Array | Uint16Array, ob: number, m: number, ticker: Ticker): boolean {
  state.fill(0, 0, m);
  for (let s = 1; s < m; s++) {
    if (state[s] === 1) continue;
    state[s] = 1;
    parent[s] = 0;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    while (head < tail) {
      const v = queue[head++] as number;
      const end = offs[ob + v + 1] as number;
      for (let e = offs[ob + v] as number; e < end; e++) {
        ticker.tick();
        const w = list[e] as number;
        if (w === 0) continue;
        if (w === v) return true;
        if (w === parent[v]) continue;
        if (state[w] === 1) return true;
        state[w] = 1;
        parent[w] = v;
        queue[tail++] = w;
      }
    }
  }
  return false;
}

function sortKeys(k: number): void {
  if (k > 32) {
    pairKeys.subarray(0, k).sort();
    return;
  }
  for (let i = 1; i < k; i++) {
    const x = pairKeys[i] as number;
    let j = i - 1;
    while (j >= 0 && (pairKeys[j] as number) > x) {
      pairKeys[j + 1] = pairKeys[j] as number;
      j--;
    }
    pairKeys[j + 1] = x;
  }
}

function find(x: number): number {
  while ((parent[x] as number) !== x) {
    parent[x] = parent[parent[x] as number] as number;
    x = parent[x] as number;
  }
  return x;
}

function hasClique(
  chunk: ShapeChunk,
  local: number,
  links: LinkChunk | null,
  n0: number,
  m: number,
  of: number,
  size: number,
  ticker: Ticker,
): boolean {
  if (size <= 0) return true;
  growNodes(m);
  let k = 0;
  for (let i = 0; i < m; i++) {
    if ((chunk.nodeKind[n0 + i] as number) === of) {
      cliqueMap[i] = k;
      cliqueCand[k++] = i;
    } else cliqueMap[i] = -1;
  }
  if (k < size) return false;
  if (size === 1) return true;
  const wd = (k + 31) >>> 5;
  if (cliqueRows.length < k * wd) cliqueRows = new Uint32Array(k * wd * 2);
  if (cliqueLevels.length < (size + 1) * wd) cliqueLevels = new Uint32Array((size + 1) * wd * 2);
  cliqueRows.fill(0, 0, k * wd);
  if (links === null) {
    const { offs, list, ob } = neighboursOf(chunk, local, n0, m);
    for (let a = 0; a < k; a++) {
      const v = ob + (cliqueCand[a] as number);
      const end = offs[v + 1] as number;
      for (let e = offs[v] as number; e < end; e++) {
        ticker.tick();
        const b = cliqueMap[list[e] as number] as number;
        if (b < 0 || a === b) continue;
        cliqueRows[a * wd + (b >>> 5)]! |= 1 << (b & 31);
      }
    }
  } else {
    const l1 = links.linkOff[local + 1] as number;
    for (let l = links.linkOff[local] as number; l < l1; l++) {
      const a = cliqueMap[links.linkA[l] as number] as number;
      const b = cliqueMap[links.linkB[l] as number] as number;
      if (a < 0 || b < 0 || a === b) continue;
      cliqueRows[a * wd + (b >>> 5)]! |= 1 << (b & 31);
      cliqueRows[b * wd + (a >>> 5)]! |= 1 << (a & 31);
    }
  }
  cliqueLevels.fill(0, 0, wd);
  for (let i = 0; i < k; i++) cliqueLevels[i >>> 5]! |= 1 << (i & 31);
  return extend(0, wd, size, ticker);
}

function extend(depth: number, wd: number, size: number, ticker: Ticker): boolean {
  const rows = cliqueRows;
  const levels = cliqueLevels;
  const base = depth * wd;
  let remaining = 0;
  for (let w = 0; w < wd; w++) remaining += popcount(levels[base + w] as number);
  const need = size - depth;
  if (remaining < need) return false;
  if (need === 1) return true;
  const next = base + wd;
  for (let w = 0; w < wd; w++) {
    let word = levels[base + w] as number;
    while (word !== 0) {
      const bit = 31 - Math.clz32(word & -word);
      word &= word - 1;
      levels[base + w] = word;
      ticker.tick();
      const v = (w << 5) + bit;
      for (let x = 0; x < wd; x++) levels[next + x] = (levels[base + x] as number) & (rows[v * wd + x] as number);
      if (extend(depth + 1, wd, size, ticker)) return true;
    }
  }
  return false;
}
