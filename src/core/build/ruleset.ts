import bundled from "../generated/ruleset-jp-fair-display.json" with { type: "json" };
import { Rational } from "../num/rational.ts";
import { nearestDouble } from "../validate/schema.ts";

export type Ruleset = Record<string, unknown>;

interface JoThresholds {
  readonly single: bigint;
  readonly multi: bigint;
}

export interface BuildRuleset {
  readonly id: string;
  readonly version: string;
  readonly tatamiMm2: bigint;
  readonly tsuboPerM2x10000: bigint;
  readonly dkMinJoTenths: JoThresholds;
  readonly ldkMinJoTenths: JoThresholds;
  readonly habitableKinds: readonly string[];
  readonly serviceKinds: readonly string[];
  readonly kitchenKinds: readonly string[];
  readonly excludedFromFloorArea: ReadonlySet<string>;
  readonly daylightRatio: readonly [num: bigint, den: bigint];
  readonly cornerMinExposureMm: number;
  readonly cornerMinAngleDeg: number;
}

export class RulesetError extends Error {}

function integer(v: unknown, what: string): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  if (v instanceof Rational && v.isInteger()) return v.num;
  throw new RulesetError(`ruleset ${what}: expected an integer`);
}

function real(v: unknown, what: string): number {
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Rational) return nearestDouble(v);
  throw new RulesetError(`ruleset ${what}: expected a number`);
}

function strings(v: unknown, what: string): string[] {
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v;
  throw new RulesetError(`ruleset ${what}: expected a list of strings`);
}

function object(v: unknown, what: string): Record<string, unknown> {
  if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  throw new RulesetError(`ruleset ${what}: expected a mapping`);
}

function thresholds(v: unknown, what: string): JoThresholds {
  const o = object(v, what);
  return { single: integer(o.single, `${what}.single`), multi: integer(o.multi, `${what}.multi`) };
}

export function parseRuleset(r: Ruleset): BuildRuleset {
  const p = object(r.params, "params");
  const ratio = p.daylight_ratio;
  if (!Array.isArray(ratio) || ratio.length !== 2) throw new RulesetError("ruleset daylight_ratio: expected [num, den]");
  if (typeof r.id !== "string" || typeof r.version !== "string") {
    throw new RulesetError("ruleset id and version: expected strings");
  }
  return {
    id: r.id,
    version: r.version,
    tatamiMm2: integer(p.tatami_mm2, "tatami_mm2"),
    tsuboPerM2x10000: integer(p.tsubo_per_m2_x10000, "tsubo_per_m2_x10000"),
    dkMinJoTenths: thresholds(p.dk_min_jo_tenths, "dk_min_jo_tenths"),
    ldkMinJoTenths: thresholds(p.ldk_min_jo_tenths, "ldk_min_jo_tenths"),
    habitableKinds: strings(p.habitable_kinds, "habitable_kinds"),
    serviceKinds: strings(p.service_kinds, "service_kinds"),
    kitchenKinds: strings(p.kitchen_kinds, "kitchen_kinds"),
    excludedFromFloorArea: new Set(strings(p.excluded_from_floor_area, "excluded_from_floor_area")),
    daylightRatio: [integer(ratio[0], "daylight_ratio[0]"), integer(ratio[1], "daylight_ratio[1]")],
    cornerMinExposureMm: real(p.corner_min_exposure_mm, "corner_min_exposure_mm"),
    cornerMinAngleDeg: real(p.corner_min_angle_deg, "corner_min_angle_deg"),
  };
}

export const DEFAULT_RULESET: Ruleset = bundled;
