import type { IPoint } from "./exact.ts";

export interface Box {
  readonly minX: bigint;
  readonly minY: bigint;
  readonly maxX: bigint;
  readonly maxY: bigint;
}

export function boxOf(rings: readonly (readonly IPoint[])[]): Box | undefined {
  let box: { minX: bigint; minY: bigint; maxX: bigint; maxY: bigint } | undefined;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      if (box === undefined) box = { minX: x, minY: y, maxX: x, maxY: y };
      else {
        if (x < box.minX) box.minX = x;
        if (x > box.maxX) box.maxX = x;
        if (y < box.minY) box.minY = y;
        if (y > box.maxY) box.maxY = y;
      }
    }
  }
  return box;
}

// `open`: whether the interiors meet (a positive-area overlap is possible); otherwise the closed boxes.
export function boxesMeet(a: Box, b: Box, open: boolean): boolean {
  return open
    ? a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
    : a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
}

// The values whose closed box contains the point (x / w, y / w), w > 0.
export type PointQuery<T> = (x: bigint, y: bigint, w: bigint) => T[];

// An interval tree on x laid over the values sorted by minX: the node of [lo, hi) is its middle entry,
// and `reach` holds the largest maxX of each node's range. A value without a box contains no point.
export function boxIndex<T>(values: readonly T[], box: (v: T) => Box | undefined): PointQuery<T> {
  const entries = values.flatMap((value) => {
    const b = box(value);
    return b === undefined ? [] : [{ box: b, value }];
  });
  entries.sort((a, c) => (a.box.minX < c.box.minX ? -1 : a.box.minX > c.box.minX ? 1 : 0));
  const reach: bigint[] = new Array(entries.length);
  const build = (lo: number, hi: number): bigint | undefined => {
    if (lo >= hi) return undefined;
    const mid = (lo + hi) >> 1;
    let m = entries[mid]!.box.maxX;
    for (const r of [build(lo, mid), build(mid + 1, hi)]) if (r !== undefined && r > m) m = r;
    reach[mid] = m;
    return m;
  };
  build(0, entries.length);
  return (x, y, w) => {
    const out: T[] = [];
    const visit = (lo: number, hi: number) => {
      if (lo >= hi) return;
      const mid = (lo + hi) >> 1;
      if (reach[mid]! * w < x) return;
      visit(lo, mid);
      const { box: b, value } = entries[mid]!;
      if (b.minX * w > x) return;
      if (x <= b.maxX * w && b.minY * w <= y && y <= b.maxY * w) out.push(value);
      visit(mid + 1, hi);
    };
    visit(0, entries.length);
    return out;
  };
}
