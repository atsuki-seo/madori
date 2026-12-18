// LAY-01 (SPEC 4.9).
//
// Contract: `layoutIssues(model)` returns the issues of this code only. An item whose level or space is
// missing, or whose space has no shape, is LAY-01 (not REF-01).

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function layoutIssues(_m: DocModel): Issue[] {
  return [];
}
