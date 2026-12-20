import { BLOCK } from "./columnar.ts";
import { numColumn } from "./model.ts";
import type { BlockSummaries, ColumnSummary, Corpus } from "./model.ts";
import { SORT_FIELDS } from "./sorted.ts";

export function buildBlockSummaries(c: Corpus): BlockSummaries {
  const blocks = Math.ceil(c.n / BLOCK);
  const out = {} as Record<(typeof SORT_FIELDS)[number], ColumnSummary>;
  for (const field of SORT_FIELDS) {
    const { col, unk } = numColumn(c, field);
    const min = new Float64Array(blocks).fill(Infinity);
    const max = new Float64Array(blocks).fill(-Infinity);
    const unknown = new Uint32Array(blocks);
    for (let b = 0; b < blocks; b++) {
      let lo = Infinity;
      let hi = -Infinity;
      let u = 0;
      for (let i = b * BLOCK; i < Math.min(c.n, (b + 1) * BLOCK); i++) {
        const v = col[i] as number;
        if (v === unk) u++;
        else {
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      min[b] = lo;
      max[b] = hi;
      unknown[b] = u;
    }
    out[field] = { min, max, unknown };
  }
  return out;
}

export function summaryBytes(s: BlockSummaries): number {
  return Object.values(s).reduce((sum, x) => sum + x.min.byteLength + x.max.byteLength + x.unknown.byteLength, 0);
}
