import { DIR8, FEATURES, UNKNOWN_I16, UNKNOWN_U32, UNKNOWN_U8 } from "./model.ts";
import type { Corpus, ValueBitmaps } from "./model.ts";

export interface BitmapOptions {
  readonly shared?: boolean;
}

export const UNKNOWN_DIR8 = DIR8.length;

export function buildBitmaps(c: Corpus, opts: BitmapOptions = {}): ValueBitmaps {
  const shared = opts.shared ?? false;
  const words = (c.n + 31) >>> 5;
  const make = (): Uint32Array => new Uint32Array(shared ? new SharedArrayBuffer(words * 4) : new ArrayBuffer(words * 4));
  const set = (count: number): Uint32Array[] => Array.from({ length: count }, make);

  const layout = set(c.layoutDict.length);
  const dir8 = set(DIR8.length + 1);
  const corner = set(3);
  const topFloor = set(3);
  const features = set(FEATURES.length);
  const known = { floor: make(), rentYen: make(), walkMin: make() };

  for (let i = 0; i < c.n; i++) {
    const w = i >>> 5;
    const bit = 1 << (i & 31);
    const lay = layout[c.layoutCode[i] as number] as Uint32Array;
    lay[w] = (lay[w] as number) | bit;
    const d = c.dir8[i] as number;
    const dm = dir8[d === UNKNOWN_U8 ? UNKNOWN_DIR8 : d] as Uint32Array;
    dm[w] = (dm[w] as number) | bit;
    const cm = corner[c.corner[i] as number] as Uint32Array;
    cm[w] = (cm[w] as number) | bit;
    const tm = topFloor[c.topFloor[i] as number] as Uint32Array;
    tm[w] = (tm[w] as number) | bit;
    if (c.floor[i] !== UNKNOWN_I16) known.floor[w] = (known.floor[w] as number) | bit;
    if (c.rentYen[i] !== UNKNOWN_U32) known.rentYen[w] = (known.rentYen[w] as number) | bit;
    if (c.walkMin[i] !== UNKNOWN_U8) known.walkMin[w] = (known.walkMin[w] as number) | bit;
    let lo = c.featLo[i] as number;
    while (lo !== 0) {
      const f = features[31 - Math.clz32(lo & -lo)] as Uint32Array;
      f[w] = (f[w] as number) | bit;
      lo &= lo - 1;
    }
    let hi = c.featHi[i] as number;
    while (hi !== 0) {
      const f = features[32 + 31 - Math.clz32(hi & -hi)] as Uint32Array;
      f[w] = (f[w] as number) | bit;
      hi &= hi - 1;
    }
  }
  return { layoutDict: [...c.layoutDict], layout, dir8, corner, topFloor, features, known };
}

export function bitmapBytes(b: ValueBitmaps): number {
  let bytes = 0;
  for (const group of [b.layout, b.dir8, b.corner, b.topFloor, b.features, Object.values(b.known)]) {
    for (const m of group) bytes += m.byteLength;
  }
  return bytes;
}
