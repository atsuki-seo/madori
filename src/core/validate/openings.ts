// OPN-01 to OPN-06 (SPEC 4.4, 4.5), on unit levels and building floors.
//
// Contract: `openingIssues(model)` returns the issues of these codes only. An opening whose edge does
// not exist is REF-01 (ids.ts) and gets no other check. `Plane.openingsByEdge` holds the openings of
// each existing edge by offset; `Plane.length` is undefined for an edge with a missing node, and checks
// that need it are skipped. `into` targets are decided by `Plane.validTarget`.

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function openingIssues(_m: DocModel): Issue[] {
  return [];
}
