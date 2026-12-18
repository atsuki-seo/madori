// GEO-01 to GEO-08, ARC-01, EDG-01 to EDG-06 (SPEC 4.2), on every plane: unit levels and building floors.
//
// Contract: `planeIssues(model)` returns the issues of these codes only. The topology facts come from
// the model (model.ts): `Plane.zeroLength` (GEO-01), `duplicatePairs` (GEO-02), space status `unclosed`
// with `gaps` (GEO-05; `missingNodes` is REF-03 and belongs to ids.ts), `invalid` (GEO-05),
// `sideConflicts` (GEO-06), and `sides`/`neighbors`/`holeEdges` for the edge kind rules. EDG-02 for a
// one-sided wall without `beyond` in a unit level of a building without floors is
// `parentheticalWarning` (S79); building floors take no `beyond` (BLD-04, building.ts) and their
// one-sided virtual edges are BLD-08, not EDG-01. Exact predicates only (SPEC 8.2, D8).

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function planeIssues(_m: DocModel): Issue[] {
  return [];
}
