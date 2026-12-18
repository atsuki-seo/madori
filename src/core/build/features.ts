import type { DataMap } from "../evaluate/data.ts";
import type { SpaceGroup } from "../validate/model.ts";
import { field, list } from "./issues.ts";

export interface Feature {
  readonly code: string;
  readonly status?: string;
  readonly count?: number;
  readonly source?: "building";
}

export interface FeatureInput {
  readonly spaceKinds: ReadonlyMap<string, { readonly kind: string; readonly group: SpaceGroup }>;
  readonly fixtures: readonly DataMap[];
  readonly equipment: readonly DataMap[];
  readonly corner: boolean | null;
  readonly topFloor: boolean | null;
  readonly amenities: readonly string[];
}

const SPACE_FEATURES = ["walk_in_closet", "shoe_closet", "walk_through_closet", "pantry", "loft", "attic_storage"];

const SIMPLE_EQUIPMENT: Readonly<Record<string, string>> = {
  floor_heating: "floor_heating",
  bathroom_dryer: "bathroom_dryer",
  dishwasher: "dishwasher",
  water_purifier: "water_purifier",
  optical_outlet: "optical_outlet",
  lan_outlet: "wired_lan",
  ventilation_24h: "ventilation_24h",
  security_camera: "security_camera",
};

function fixtureFeature(f: DataMap, spaces: FeatureInput["spaceKinds"]): string | undefined {
  const spec = field(f, "spec") as DataMap | undefined;
  const space = spaces.get(f.space as string);
  switch (f.kind) {
    case "vanity":
      return space?.kind === "washroom" ? "independent_vanity" : undefined;
    case "washer_space":
      return space !== undefined && space.group !== "outdoor" ? "indoor_washer_space" : undefined;
    case "kitchen_counter":
      return field(spec, "style") === "face_to_face" ? "face_to_face_kitchen" : undefined;
    case "bathtub":
      return field(spec, "reheating") === true ? "reheating" : undefined;
    case "toilet":
      return field(spec, "warm_water_washing") === true ? "warm_water_toilet_seat" : undefined;
    case "cooktop":
      return field(spec, "fuel") === "ih" ? "ih_cooktop" : undefined;
    default:
      return undefined;
  }
}

function equipmentFeatures(q: DataMap, spaces: FeatureInput["spaceKinds"]): string[] {
  const spec = field(q, "spec") as DataMap | undefined;
  const type = q.type as string;
  if (Object.hasOwn(SIMPLE_EQUIPMENT, type)) return [SIMPLE_EQUIPMENT[type]!];
  switch (type) {
    case "tv_outlet": {
      const bands = (field(spec, "bands") ?? []) as readonly string[];
      return [
        ...(bands.includes("bs") || bands.includes("cs") ? ["bs_cs"] : []),
        ...(bands.includes("catv") ? ["catv"] : []),
      ];
    }
    case "intercom":
      return field(spec, "tv_monitor") === true ? ["tv_intercom"] : [];
    case "heater": {
      const kind = field(spec, "kind");
      return kind === undefined ? [] : [`heater_${kind as string}`];
    }
    case "water_heater":
      return field(spec, "kind") === "eco_cute" ? ["eco_cute"] : [];
    case "drying_rack": {
      const space = field(q.mount as DataMap, "space");
      const group = space === undefined ? undefined : spaces.get(space as string)?.group;
      return group !== undefined && group !== "outdoor" ? ["indoor_drying"] : [];
    }
    default:
      return [];
  }
}

// SPEC 9.7 with the mapping of the reference implementation (spec/tools/build.py, derive_unit), which the
// spec leaves to "a fixed mapping". Elements with status `absent` are not counted (S66). Left-behind
// fixtures and equipment are listed apart from the features, as 9.7 says; the reference lists only
// equipment and counts left-behind fixtures as features.
export function features(input: FeatureInput): { features: Feature[]; leftBehind: string[] } {
  const out: Feature[] = [];
  const leftBehind: string[] = [];
  // A feature already present with the same values for the given keys is not added again; keys it was
  // not given are not compared, so a plain feature hides a later one that differs only in status.
  const add = (code: string, extra: Omit<Feature, "code"> = {}) => {
    const keys = Object.keys(extra) as (keyof typeof extra)[];
    if (!out.some((f) => f.code === code && keys.every((k) => f[k] === extra[k]))) out.push({ code, ...extra });
  };
  const kinds = new Set([...input.spaceKinds.values()].map((s) => s.kind));
  if (kinds.has("toilet") && kinds.has("bathroom")) add("separate_bath_toilet");
  for (const k of SPACE_FEATURES) if (kinds.has(k)) add(k);

  for (const f of input.fixtures) {
    const status = field(f, "status");
    if (status === "absent") continue;
    if (status === "left_behind") {
      leftBehind.push(f.id as string);
      continue;
    }
    const code = fixtureFeature(f, input.spaceKinds);
    if (code !== undefined) add(code);
  }

  const aircon = new Map<string, number>();
  for (const q of input.equipment) {
    const status = (field(q, "status") as string | undefined) ?? "installed";
    if (status === "absent") continue;
    if (status === "left_behind") {
      leftBehind.push(q.id as string);
      continue;
    }
    if (q.type === "aircon") {
      aircon.set(status, (aircon.get(status) ?? 0) + Number((field(q, "quantity") as bigint | undefined) ?? 1n));
      continue;
    }
    const extra = status === "installed" ? {} : { status };
    for (const code of equipmentFeatures(q, input.spaceKinds)) add(code, extra);
  }
  for (const [status, count] of aircon) add("aircon", { count, ...(status === "installed" ? {} : { status }) });
  if (input.corner === true) add("corner_unit");
  if (input.topFloor === true) add("top_floor");
  for (const a of input.amenities) add(a, { source: "building" });
  return { features: out, leftBehind };
}

export function fixturesOf(levels: readonly { readonly data: DataMap }[]): DataMap[] {
  return levels.flatMap((lv) => [...list(lv.data, "fixtures")]);
}
