// LAY-01 (SPEC 4.9).
//
// Contract: `layoutIssues(model)` returns the issues of this code only. An item whose level or space is
// missing, or whose space has no shape, is LAY-01 (not REF-01).

import type { DataMap } from "../evaluate/data.ts";
import { fitsIn } from "./equipment.ts";
import { type Issue, issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function layoutIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  for (const b of m.buildings) {
    for (const t of b.unitTypes) {
      for (const lay of (t.data.layouts ?? []) as readonly DataMap[]) {
        for (const it of lay.items as readonly DataMap[]) {
          const at = `unit type ${t.id} layout item ${it.id as string}`;
          const lv = t.levels.find((x) => x.id === it.level);
          const shape = lv?.plane.shape(it.space as string);
          if (lv === undefined) out.push(issue("LAY-01", `${at}: level "${it.level as string}" does not exist`));
          else if (shape === undefined) {
            out.push(issue("LAY-01", `${at}: space "${it.space as string}" has no closed outline on level ${lv.id}`));
          } else if (!fitsIn(it, shape.region)) out.push(issue("LAY-01", `${at}: the footprint leaves the space`));
        }
      }
    }
  }
  return out;
}
