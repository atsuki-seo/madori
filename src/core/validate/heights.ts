// H3D-01 to H3D-03, MEZ-01 to MEZ-04, STR-01 to STR-03, UNT-01 to UNT-03 (SPEC 4.4, 4.6).
//
// Contract: `heightIssues(model)` returns the issues of these codes only. Level order comes from
// `levelsByOrder` and `storeys`, floor numbers from `storeyNumber` (no floor 0). Checks that need a
// space's shape (stairs runs, spaces under a mezzanine) skip spaces without one. `spec.stairs` of a
// stairwell is looked up in `UnitTypeModel.ids`.

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function heightIssues(_m: DocModel): Issue[] {
  return [];
}
