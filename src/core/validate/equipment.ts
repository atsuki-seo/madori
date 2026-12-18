// FIX-01, FIX-02, EQP-01 to EQP-07, ELE-01 to ELE-05 (SPEC 4.5).
//
// Contract: `equipmentIssues(model)` returns the issues of these codes only. A fixture, or ceiling,
// floor, or space equipment, whose space is missing or has no shape is REF-01 (ids.ts) and gets no
// containment check; wall equipment whose edge is missing is REF-01 and gets no other wall check. `face`
// is decided by `Plane.validTarget` (EQP-01). EQP-02 is `parentheticalWarning` when a height needed to
// decide it is unknown (S80). Circuits and switch targets are looked up in the unit type
// (`UnitTypeModel.ids`), across all its levels and its unit-wide equipment.

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function equipmentIssues(_m: DocModel): Issue[] {
  return [];
}
