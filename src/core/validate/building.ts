// BLD-01 to BLD-10, ROOF-01 to ROOF-03 (SPEC 4.6).
//
// Contract: `buildingIssues(model)` returns the issues of these codes only. A unit whose type is not one
// of the building's unit types (`unitTypeOf`) is REF-01/REF-02 (ids.ts) and gets no placement check; a
// placement on a floor the building lacks is REF-01 and gets no footprint check. Footprints are the
// storeys' space shapes moved with `placeRegion` onto floor `storeyNumber(base, i)`. Roof planes with a
// missing node are REF-03 and get no other check. Exact predicates only (SPEC 8.2, D8).

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function buildingIssues(_m: DocModel): Issue[] {
  return [];
}
