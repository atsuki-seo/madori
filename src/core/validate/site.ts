// SITE-01 to SITE-04, EXT-01 (SPEC 4.7, 4.6).
//
// Contract: `siteIssues(model)` returns the issues of these codes only. Buildings are moved onto the
// site with their `placement` after units are moved onto their floors (`placeRegion`). Exact predicates
// only (SPEC 8.2, D8).

import type { Issue } from "./issue.ts";
import type { DocModel } from "./model.ts";

export function siteIssues(_m: DocModel): Issue[] {
  return [];
}
