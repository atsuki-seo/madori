import model from "../../src/core/generated/model.json" with { type: "json" };

export type SpaceGroup =
  | "habitable"
  | "service"
  | "kitchen"
  | "storage"
  | "wet"
  | "circulation"
  | "special"
  | "outdoor"
  | "common";

export const FEATURES: readonly string[] = Object.keys(model.vocab.feature);
export const SPACE_KINDS: readonly string[] = Object.keys(model.vocab.space_kind);
export const SPACE_GROUP = model.vocab.space_group as Readonly<Record<string, SpaceGroup>>;

export const EXTERIOR = "exterior";
export const NODE_KINDS: readonly string[] = [EXTERIOR, ...SPACE_KINDS];

export const DIR8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Dir8 = (typeof DIR8)[number];

export interface Shape {
  readonly kinds: readonly string[];
  readonly links: readonly (readonly [number, number])[];
}

export interface UnitRecord {
  readonly id: number;
  readonly layout: string | null;
  readonly habitable: number;
  readonly floorAreaMm2: number;
  readonly dir8: Dir8 | null;
  readonly corner: boolean | null;
  readonly topFloor: boolean | null;
  readonly floor: number | null;
  readonly rentYen: number | null;
  readonly walkMin: number | null;
  readonly features: readonly string[];
  readonly shape: Shape;
}

export type NumField = "habitable" | "floorAreaMm2" | "floor" | "rentYen" | "walkMin";
export type NullableField = "layout" | "dir8" | "corner" | "topFloor" | "floor" | "rentYen" | "walkMin";

export type Pred =
  | { readonly op: "and"; readonly of: readonly Pred[] }
  | { readonly op: "or"; readonly of: readonly Pred[] }
  | { readonly op: "not"; readonly of: Pred }
  | { readonly op: "known"; readonly field: NullableField }
  | { readonly op: "in"; readonly field: "layout" | "dir8"; readonly values: readonly string[] }
  | { readonly op: "range"; readonly field: NumField; readonly min?: number; readonly max?: number }
  | { readonly op: "is"; readonly field: "corner" | "topFloor"; readonly value: boolean }
  | { readonly op: "hasAll" | "hasAny"; readonly values: readonly string[] }
  | { readonly op: "shape"; readonly pattern: ShapePattern };

export type ShapePattern =
  | { readonly kind: "noLink"; readonly from: readonly string[]; readonly to: readonly string[] }
  | { readonly kind: "reachAvoiding"; readonly targets: readonly string[]; readonly avoid: readonly string[] }
  | { readonly kind: "cycle" }
  | { readonly kind: "clique"; readonly of: string; readonly size: number };

export interface Query {
  readonly id: string;
  readonly where: Pred;
  readonly orderBy?: { readonly field: NumField; readonly dir: "asc" | "desc" };
  readonly offset: number;
  readonly limit: number;
}

export interface QueryResult {
  readonly count: number;
  readonly ids: readonly number[];
  readonly hitHash?: string;
}

export interface Budget {
  readonly deadline: number;
}

export class BudgetExceeded extends Error {
  constructor(readonly queryId: string) {
    super(`query ${queryId} exceeded its time budget`);
  }
}

export function combineHitHashes(digests: readonly string[]): string {
  let lo = 0;
  let hi = 0;
  for (const d of digests) {
    const sum = lo + Number.parseInt(d.slice(8), 16);
    lo = sum >>> 0;
    hi = (hi + Number.parseInt(d.slice(0, 8), 16) + (sum > 0xffffffff ? 1 : 0)) >>> 0;
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

export interface ShapeFact {
  readonly T: Uint32Array;
  readonly U: Uint32Array;
}

export interface ShapeFacts {
  readonly generation: string;
  readonly n: number;
  readonly byKey: ReadonlyMap<string, ShapeFact>;
}

export interface ValueBitmaps {
  readonly layoutDict: readonly (string | null)[];
  readonly layout: readonly Uint32Array[];
  readonly dir8: readonly Uint32Array[];
  readonly corner: readonly Uint32Array[];
  readonly topFloor: readonly Uint32Array[];
  readonly features: readonly Uint32Array[];
  readonly known: Readonly<Record<"floor" | "rentYen" | "walkMin", Uint32Array>>;
}

export class HitHasher {
  #lo = 0;
  #hi = 0;
  add(id: number): void {
    let a = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
    a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
    a ^= a >>> 16;
    let b = Math.imul((id + 0x7f4a7c15) | 0, 0x27d4eb2f);
    b = Math.imul(b ^ (b >>> 15), 0x165667b1);
    b ^= b >>> 13;
    const lo = (this.#lo >>> 0) + (a >>> 0);
    this.#lo = lo >>> 0;
    this.#hi = (this.#hi + (b >>> 0) + (lo > 0xffffffff ? 1 : 0)) >>> 0;
  }
  digest(): string {
    return this.#hi.toString(16).padStart(8, "0") + this.#lo.toString(16).padStart(8, "0");
  }
}

export const UNKNOWN_U8 = 255;
export const UNKNOWN_U32 = 0xffffffff;
export const UNKNOWN_I16 = -32768;
export const TRI_FALSE = 0;
export const TRI_TRUE = 1;
export const TRI_UNKNOWN = 2;

export interface Corpus {
  readonly n: number;
  readonly generation: string;
  readonly layoutDict: readonly (string | null)[];
  readonly layoutCode: Uint16Array;
  readonly habitable: Uint8Array;
  readonly floorAreaMm2: Float64Array;
  readonly dir8: Uint8Array;
  readonly corner: Uint8Array;
  readonly topFloor: Uint8Array;
  readonly floor: Int16Array;
  readonly rentYen: Uint32Array;
  readonly walkMin: Uint8Array;
  readonly featLo: Uint32Array;
  readonly featHi: Uint32Array;
  readonly shapeOf: Uint32Array;
  readonly shapes: ShapeStore;
}

export function numColumn(c: Corpus, field: NumField): { readonly col: ArrayLike<number>; readonly unk: number } {
  switch (field) {
    case "habitable":
      return { col: c.habitable, unk: NaN };
    case "floorAreaMm2":
      return { col: c.floorAreaMm2, unk: NaN };
    case "floor":
      return { col: c.floor, unk: UNKNOWN_I16 };
    case "rentYen":
      return { col: c.rentYen, unk: UNKNOWN_U32 };
    case "walkMin":
      return { col: c.walkMin, unk: UNKNOWN_U8 };
  }
}

export interface SortIndex {
  readonly field: NumField;
  readonly perm: Uint32Array;
  readonly known: number;
}

export type SortIndexes = Readonly<Partial<Record<NumField, SortIndex>>>;

export interface ColumnSummary {
  readonly min: Float64Array;
  readonly max: Float64Array;
  readonly unknown: Uint32Array;
}

export type BlockSummaries = Readonly<Record<NumField, ColumnSummary>>;

export type ShapeForm = "links" | "adjacency" | "compact";

export interface LinkChunk {
  readonly form: "links";
  readonly first: number;
  readonly count: number;
  readonly nodeOff: Uint32Array;
  readonly nodeKind: Uint8Array;
  readonly linkOff: Uint32Array;
  readonly linkA: Uint16Array;
  readonly linkB: Uint16Array;
  readonly pairBloom: Uint32Array;
  readonly adjOff?: Uint32Array;
  readonly adj?: Uint16Array;
}

export const WIDE_NODES = 256;

export interface CompactChunk {
  readonly form: "compact";
  readonly first: number;
  readonly count: number;
  readonly nodeOff: Uint32Array;
  readonly nodeKind: Uint8Array;
  readonly degree: Uint8Array;
  readonly adjStart: Uint32Array;
  readonly adj: Uint8Array;
  readonly wide: Uint16Array;
  readonly pairBloom: Uint32Array;
}

export type ShapeChunk = LinkChunk | CompactChunk;

export interface ShapeStore {
  readonly count: number;
  chunks(): Iterable<ShapeChunk>;
}

export function pairBit(a: number, b: number): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return (Math.imul(lo * 131 + hi, 0x9e3779b1) >>> 26) & 63;
}

export class Rng {
  #a: number;
  #b: number;
  #c: number;
  #d: number;
  constructor(seed: number) {
    this.#a = seed | 0 || 1;
    this.#b = 0x6c078965;
    this.#c = 0x5f3759df;
    this.#d = 0x2545f491;
    for (let i = 0; i < 16; i++) this.u32();
  }
  u32(): number {
    let t = this.#a ^ (this.#a << 11);
    this.#a = this.#b;
    this.#b = this.#c;
    this.#c = this.#d;
    this.#d = this.#d ^ (this.#d >>> 19) ^ t ^ (t >>> 8);
    return this.#d >>> 0;
  }
  float(): number {
    return this.u32() / 0x100000000;
  }
  int(lo: number, hiInclusive: number): number {
    return lo + Math.floor(this.float() * (hiInclusive - lo + 1));
  }
  pick<T>(xs: readonly T[]): T {
    const x = xs[Math.floor(this.float() * xs.length)];
    if (x === undefined) throw new Error("pick from an empty list");
    return x;
  }
}
