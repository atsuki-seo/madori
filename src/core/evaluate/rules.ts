// Contract for P5-2 (SPEC 5.11, 6.2 step 5). Evaluation calls `applyRules` once, after the whole
// document is expanded, with the expanded document and the top-level `rules` value as read (undefined
// when absent). It returns the document with rules applied and, when there are rules, `applied`: each
// rule id (in written order) to the ids of the units it matched, which evaluation writes into
// `provenance.rules_applied`. Evaluate added content with `x.walk(add, x.params, ["rules", i, "add", j],
// undefined)` so it shares the document-wide repeat count. The returned document may share structure
// with `doc`; evaluation does not use `doc` afterwards.
// Until P5-2, any non-empty `rules` throws NotImplementedError.

import type { DataMap } from "./data.ts";
import type { Source } from "./load.ts";
import { type Expansion, NotImplementedError } from "./seam.ts";

export interface RulesOutcome {
  readonly doc: DataMap;
  readonly applied: ReadonlyMap<string, readonly string[]> | undefined;
}

export function applyRules(doc: DataMap, rules: Source | undefined, _x: Expansion): RulesOutcome {
  if (rules === undefined || rules === null || (Array.isArray(rules) && rules.length === 0)) {
    return { doc, applied: undefined };
  }
  throw new NotImplementedError("rules");
}
