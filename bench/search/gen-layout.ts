import { EXTERIOR, type Rng, SPACE_GROUP, SPACE_KINDS, type Shape } from "./model.ts";

export const CELL_MM = 910;
export const BALCONY_DEPTH = 2;
const COMB_ROW_DEPTH = 4;
const COMB_HALL_DEPTH = 2;
const COMB_ROOM_WIDTH = 3;
const CELLS_PER_LEAF = 10;
const APARTMENT_MAX_SPACES = 24;
const VIRTUAL_RATE = 0.2;
const STORAGE_KINDS = ["closet", "closet", "oshiire", "storeroom", "walk_in_closet", "pantry", "shoe_closet", "service_room", "pipe_space", "meter_box"];
const JO_PER_CELL = (CELL_MM * CELL_MM) / 1_620_000;

export interface GenKnobs {
  spaces: number;
  habitableShare: number;
  extraDoorRate: number;
  unknownRate: number;
  manySameKind?: { kind: string; count: number };
}

export type Side = "N" | "E" | "S" | "W";

export interface Cells {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface LayoutSpace extends Cells {
  readonly kind: string;
}

export interface LayoutLink {
  readonly a: number;
  readonly b: number;
  readonly virtual: boolean;
  readonly count: number;
}

export interface LayoutWindow {
  readonly space: number;
  readonly side: Side;
}

export interface Layout {
  readonly width: number;
  readonly height: number;
  readonly spaces: readonly LayoutSpace[];
  readonly links: readonly LayoutLink[];
  readonly windows: readonly LayoutWindow[];
  readonly entrance: number;
  readonly balcony: number | null;
  readonly apartmentLike: boolean;
}

export interface CornerGrid {
  readonly vert: ReadonlyMap<number, readonly number[]>;
  readonly horiz: ReadonlyMap<number, readonly number[]>;
}

export interface Adjacency {
  readonly a: number;
  readonly b: number;
  readonly vertical: boolean;
  readonly line: number;
  readonly lo: number;
  readonly hi: number;
}

export function cornerGrid(rects: readonly Cells[]): CornerGrid {
  const vert = new Map<number, Set<number>>();
  const horiz = new Map<number, Set<number>>();
  const add = (m: Map<number, Set<number>>, k: number, v: number) => {
    let s = m.get(k);
    if (s === undefined) m.set(k, (s = new Set()));
    s.add(v);
  };
  for (const r of rects) {
    for (const x of [r.x0, r.x1]) for (const y of [r.y0, r.y1]) {
      add(vert, x, y);
      add(horiz, y, x);
    }
  }
  const sorted = (m: Map<number, Set<number>>) => new Map([...m].map(([k, s]) => [k, [...s].sort((p, q) => p - q)]));
  return { vert: sorted(vert), horiz: sorted(horiz) };
}

export function between(sortedValues: readonly number[] | undefined, lo: number, hi: number, inclusive: boolean): number {
  if (sortedValues === undefined) return 0;
  let n = 0;
  for (const v of sortedValues) if (inclusive ? v >= lo && v <= hi : v > lo && v < hi) n++;
  return n;
}

export function adjacency(rects: readonly Cells[]): Adjacency[] {
  const out: Adjacency[] = [];
  const lines = (pick: (r: Cells) => number) => {
    const m = new Map<number, number[]>();
    rects.forEach((r, i) => {
      const k = pick(r);
      const l = m.get(k);
      if (l === undefined) m.set(k, [i]);
      else l.push(i);
    });
    return m;
  };
  const scan = (vertical: boolean) => {
    const high = lines((r) => (vertical ? r.x1 : r.y1));
    const low = lines((r) => (vertical ? r.x0 : r.y0));
    for (const [line, as] of high) {
      for (const a of as) {
        for (const b of low.get(line) ?? []) {
          const ra = rects[a]!;
          const rb = rects[b]!;
          const lo = vertical ? Math.max(ra.y0, rb.y0) : Math.max(ra.x0, rb.x0);
          const hi = vertical ? Math.min(ra.y1, rb.y1) : Math.min(ra.x1, rb.x1);
          if (hi > lo) out.push({ a: Math.min(a, b), b: Math.max(a, b), vertical, line, lo, hi });
        }
      }
    }
  };
  scan(true);
  scan(false);
  return out;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function partition(r: Cells, k: number, rng: Rng, out: Cells[]): void {
  if (k === 1) {
    out.push(r);
    return;
  }
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  const k1 = clamp(Math.round(k * (0.3 + 0.4 * rng.float())), 1, k - 1);
  const k2 = k - k1;
  const cutRange = (d: number, other: number) => {
    const lo = Math.max(d >= 4 ? 2 : 1, Math.ceil((k1 * 2) / other));
    const hi = Math.min(d - (d >= 4 ? 2 : 1), d - Math.ceil((k2 * 2) / other));
    return lo <= hi ? { lo, hi } : undefined;
  };
  const vr = cutRange(w, h);
  const hr = cutRange(h, w);
  if (vr === undefined && hr === undefined) throw new Error("a rectangle is too small for its spaces");
  const vertical = vr !== undefined && (hr === undefined || (w > h * 1.25 ? true : h > w * 1.25 ? false : rng.float() < 0.5));
  if (vertical) {
    const c = r.x0 + clamp(Math.round((w * k1) / k), vr!.lo, vr!.hi);
    partition({ ...r, x1: c }, k1, rng, out);
    partition({ ...r, x0: c }, k2, rng, out);
  } else {
    const c = r.y0 + clamp(Math.round((h * k1) / k), hr!.lo, hr!.hi);
    partition({ ...r, y1: c }, k1, rng, out);
    partition({ ...r, y0: c }, k2, rng, out);
  }
}

function splitInto(total: number, parts: number): number[] {
  const base = Math.floor(total / parts);
  const extra = total - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

interface Plan {
  hall: number;
  kitchens: number;
  habitable: number;
  wet: string[];
  storage: number;
}

function planRest(restK: number, habitable: number): Plan {
  let rest = restK - 5;
  const reserve = restK >= 8 ? 2 : restK >= 7 ? 1 : 0;
  const hab = clamp(habitable, 1, rest - reserve);
  rest -= hab;
  const extraKitchens = Math.min(rest, Math.floor(restK / 60));
  rest -= extraKitchens;
  const sets = Math.min(Math.floor(rest / 3), Math.floor(restK / 40));
  rest -= 3 * sets;
  const hall = rest > 0 ? Math.max(1, Math.round(rest * 0.4)) : 0;
  const wet = ["bathroom", "washroom", "toilet"];
  for (let i = 0; i < sets; i++) wet.push("bathroom", "washroom", "toilet");
  return { hall, kitchens: 1 + extraKitchens, habitable: hab, wet, storage: rest - hall };
}

function kitchenKind(cells: number, rng: Rng): string {
  const jo = cells * JO_PER_CELL;
  if (jo >= 10.5) return rng.float() < 0.8 ? "ldk" : "ld";
  if (jo >= 6.5) return rng.float() < 0.8 ? "dk" : "d";
  return rng.float() < 0.8 ? "k" : "l";
}

function assignKinds(leaves: readonly Cells[], plan: Plan, width: number, height: number, pairs: readonly Adjacency[], rng: Rng): string[] {
  const n = leaves.length;
  const kinds: string[] = new Array<string>(n).fill("");
  const area = leaves.map((r) => (r.x1 - r.x0) * (r.y1 - r.y0));
  const perim = leaves.map((r) => Number(r.x0 === 0) + Number(r.y0 === 0) + Number(r.x1 === width) + Number(r.y1 === height));
  const touchN = leaves.map((r) => r.y1 === height);
  const near: number[][] = leaves.map(() => []);
  for (const p of pairs) {
    if (p.a < n && p.b < n) {
      near[p.a]!.push(p.b);
      near[p.b]!.push(p.a);
    }
  }
  const pool = new Set(leaves.keys());
  const take = (candidates: Iterable<number>, score: (i: number) => number): number => {
    let best = -1;
    let bestScore = -Infinity;
    for (const i of candidates) {
      const s = score(i) + rng.float();
      if (s > bestScore) {
        best = i;
        bestScore = s;
      }
    }
    pool.delete(best);
    return best;
  };
  const entrance = take([...pool].filter((i) => touchN[i]!), (i) => -area[i]! * 0.2);
  kinds[entrance] = "entrance";
  const halls: number[] = [];
  for (let h = 0; h < plan.hall; h++) {
    const i = take(pool, (i) => near[i]!.length + (near[i]!.includes(entrance) ? 3 : 0) + (Math.max(leaves[i]!.x1 - leaves[i]!.x0, leaves[i]!.y1 - leaves[i]!.y0) >= 2 * Math.min(leaves[i]!.x1 - leaves[i]!.x0, leaves[i]!.y1 - leaves[i]!.y0) ? 2 : 0));
    halls.push(i);
    kinds[i] = rng.float() < 0.8 ? "hallway" : "hall";
  }
  const nearHall = (i: number) => (near[i]!.some((j) => halls.includes(j)) ? 2 : 0);
  for (let k = 0; k < plan.kitchens; k++) {
    const i = take(pool, (i) => area[i]! * 0.3 + perim[i]! * 2 + nearHall(i));
    kinds[i] = kitchenKind(area[i]!, rng);
  }
  for (let k = 0; k < plan.habitable; k++) {
    const i = take(pool, (i) => perim[i]! * 3 + area[i]! * 0.2 + nearHall(i));
    kinds[i] = rng.float() < 0.25 ? "japanese" : "western";
  }
  for (const kind of plan.wet) kinds[take(pool, (i) => -area[i]! * 0.3 - perim[i]! + nearHall(i))] = kind;
  for (const i of pool) kinds[i] = rng.pick(STORAGE_KINDS);
  return kinds;
}

class DisjointSet {
  readonly #parent: number[];
  constructor(n: number) {
    this.#parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    let r = i;
    while (this.#parent[r] !== r) r = this.#parent[r]!;
    let c = i;
    while (this.#parent[c] !== r) {
      const next = this.#parent[c]!;
      this.#parent[c] = r;
      c = next;
    }
    return r;
  }
  union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    this.#parent[ra] = rb;
    return true;
  }
}

const group = (kind: string) => SPACE_GROUP[kind];
const indoor = (kind: string) => group(kind) !== "outdoor" && group(kind) !== "common";

export function generateLayout(knobs: GenKnobs, rng: Rng): Layout {
  const { spaces: total, manySameKind: comb } = knobs;
  if (!Number.isInteger(total) || total < 6 || total > 1000) throw new Error(`spaces must be an integer from 6 to 1000, got ${total}`);
  if (comb !== undefined) {
    if (!SPACE_KINDS.includes(comb.kind) || group(comb.kind) === "common") throw new Error(`manySameKind: unusable kind ${comb.kind}`);
    if (!Number.isInteger(comb.count) || comb.count < 2 || total < comb.count + 8) throw new Error("manySameKind: count must be at least 2 and leave 8 spaces for the rest");
  }
  const balcony = total >= 9 && rng.float() < 0.6;
  const combCount = comb?.count ?? 0;
  const restK = total - (balcony ? 1 : 0) - (comb === undefined ? 0 : combCount + 1);

  const rects: Cells[] = [];
  let kindOf: string[] = [];
  let width: number;
  let height: number;
  let restWidth: number;
  const rectArea = restK * CELLS_PER_LEAF;
  if (comb === undefined) {
    height = Math.max(3, Math.round(Math.sqrt(rectArea / (1 + rng.float()))));
    width = Math.ceil(rectArea / height);
    restWidth = width;
  } else {
    height = 2 * COMB_ROW_DEPTH + COMB_HALL_DEPTH;
    restWidth = restK;
    width = restWidth + COMB_ROOM_WIDTH * Math.ceil(combCount / 2);
  }
  partition({ x0: 0, y0: 0, x1: restWidth, y1: height }, restK, rng, rects);
  const combKinds: string[] = [];
  if (comb !== undefined) {
    const columns = Math.ceil(combCount / 2);
    const hallY0 = COMB_ROW_DEPTH;
    rects.push({ x0: restWidth, y0: hallY0, x1: width, y1: hallY0 + COMB_HALL_DEPTH });
    combKinds.push("hallway");
    const rows: [number, number, number][] = [
      [hallY0 + COMB_HALL_DEPTH, height, columns],
      [0, hallY0, combCount - columns],
    ];
    for (const [y0, y1, parts] of rows) {
      let x = restWidth;
      for (const w of splitInto(width - restWidth, parts)) {
        rects.push({ x0: x, y0, x1: x + w, y1 });
        combKinds.push(comb.kind);
        x += w;
      }
    }
  }
  if (balcony) {
    rects.push({ x0: 0, y0: -BALCONY_DEPTH, x1: width, y1: 0 });
    combKinds.push(rng.pick(["balcony", "balcony", "balcony", "terrace"]));
  }

  const pairs = adjacency(rects);
  const combHabitable = comb !== undefined && group(comb.kind) === "habitable" ? combCount : 0;
  const plan = planRest(restK, Math.round(knobs.habitableShare * total) - combHabitable);
  kindOf = [...assignKinds(rects.slice(0, restK), plan, width, height, pairs, rng), ...combKinds];
  const spaces: LayoutSpace[] = rects.map((r, i) => ({ ...r, kind: kindOf[i]! }));
  const entrance = kindOf.indexOf("entrance");
  const balconyIndex = balcony ? rects.length - 1 : null;
  const grid = cornerGrid(rects);
  const isCombRoom = (i: number) => comb !== undefined && i > restK && i <= restK + combCount;
  const isHall = (i: number) => comb !== undefined && i === restK;

  const segments = (p: Adjacency) => between((p.vertical ? grid.vert : grid.horiz).get(p.line), p.lo, p.hi, false) + 1;
  const sets = new DisjointSet(rects.length);
  const virtual: LayoutLink[] = [];
  const candidates: { p: Adjacency; weight: number }[] = [];
  for (const p of pairs) {
    const ka = kindOf[p.a]!;
    const kb = kindOf[p.b]!;
    const ga = group(ka);
    const gb = group(kb);
    const mix = new Set([ga, gb]);
    const eligible =
      indoor(ka) && indoor(kb) && !isHall(p.a) && !isHall(p.b) && !isCombRoom(p.a) && !isCombRoom(p.b) &&
      (mix.has("circulation") ? mix.size === 1 || mix.has("kitchen") || mix.has("habitable") : mix.has("kitchen") && mix.has("habitable"));
    if (eligible && rng.float() < VIRTUAL_RATE) {
      sets.union(p.a, p.b);
      virtual.push({ a: p.a, b: p.b, virtual: true, count: segments(p) });
      continue;
    }
    let weight = rng.float();
    if (ga !== "circulation" && gb !== "circulation") weight += 2;
    if (isHall(p.a) !== isHall(p.b) && (isCombRoom(p.a) || isCombRoom(p.b))) weight = -1;
    if (balcony && (p.a === balconyIndex || p.b === balconyIndex)) weight = (ga === "habitable" || gb === "habitable" ? 0 : 3) + rng.float();
    candidates.push({ p, weight });
  }
  candidates.sort((x, y) => x.weight - y.weight);
  const doors: LayoutLink[] = [{ a: entrance, b: -1, virtual: false, count: 1 }];
  const extra: Adjacency[] = [];
  for (const { p } of candidates) {
    if (sets.union(p.a, p.b)) doors.push({ a: p.a, b: p.b, virtual: false, count: 1 });
    else extra.push(p);
  }
  for (const p of extra) {
    const row = isCombRoom(p.a) && isCombRoom(p.b);
    if (rng.float() < (row ? Math.max(knobs.extraDoorRate, 0.5) : knobs.extraDoorRate)) doors.push({ a: p.a, b: p.b, virtual: false, count: 1 });
  }

  const apartmentLike = total <= APARTMENT_MAX_SPACES;
  const windows: LayoutWindow[] = [];
  spaces.forEach((s, i) => {
    const g = group(s.kind);
    if (g !== "habitable" && g !== "kitchen") return;
    const sides: [Side, boolean][] = [["S", s.y0 === 0], ["N", s.y1 === height], ["E", s.x1 === width], ["W", s.x0 === 0]];
    for (const [side, touches] of sides) if (touches && (side === "S" || !apartmentLike)) windows.push({ space: i, side });
  });
  return { width, height, spaces, links: [...doors, ...virtual], windows, entrance, balcony: balconyIndex, apartmentLike };
}

export function layoutShape(layout: Layout): Shape {
  const links: [number, number][] = [];
  for (const l of layout.links) for (let i = 0; i < l.count; i++) links.push([l.a + 1, l.b + 1]);
  return { kinds: [EXTERIOR, ...layout.spaces.map((s) => s.kind)], links };
}
