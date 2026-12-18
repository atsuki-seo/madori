import { build, type DataMap, type Ruleset } from "../../src/core/index.ts";
import bundled from "../../src/core/generated/ruleset-jp-fair-display.json" with { type: "json" };
import type { Value, ValueObject } from "../lib/fixtures.ts";
import { toData } from "./validate.ts";

// `ruleset_params` replaces whole values of the bundled ruleset's `params` (conformance/FORMAT.md).
export function rulesetWith(params: Value | undefined): Ruleset | undefined {
  if (params === undefined) return undefined;
  const replaced = toData(params) as DataMap;
  return { ...bundled, params: { ...bundled.params, ...replaced } };
}

export default (input: Value): unknown => {
  const { doc, source, ruleset_params } = input as ValueObject;
  const ruleset = rulesetWith(ruleset_params);
  const r = build(toData(doc ?? null) as DataMap, {
    ...(typeof source === "string" ? { source } : {}),
    ...(ruleset !== undefined ? { ruleset } : {}),
  });
  return r.ok ? { ok: r.result } : { error: { kind: "rejected" } };
};
