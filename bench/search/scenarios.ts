import { SPACE_GROUP, type Pred, type Query, type ShapePattern, type UnitRecord } from "./model.ts";

export type Tier = "smoke" | "realistic" | "adversarial";

export interface SynthKnobs {
  readonly n: number;
  readonly seed: number;
  readonly spacesMean: number;
  readonly spacesMax: number;
  readonly uniqueShapes: boolean;
  readonly poolSize: number;
  readonly unknownRate: number;
  readonly extraDoorRate: number;
  readonly manySameKind?: { readonly kind: string; readonly count: number; readonly share: number };
}

export interface Target {
  readonly p99Ms: number;
  readonly provisional: true;
}

export type OracleMode = "full" | "sample" | "off";

export interface Calibration {
  readonly rentYen: (q: number) => number;
  readonly floorAreaMm2: (q: number) => number;
  readonly layouts: readonly string[];
}

export const CALIBRATION_IDS = 20_000;

export function calibrate(records: Iterable<UnitRecord>): Calibration {
  const rents: number[] = [];
  const areas: number[] = [];
  const layoutCount = new Map<string, number>();
  for (const r of records) {
    if (r.rentYen !== null) rents.push(r.rentYen);
    areas.push(r.floorAreaMm2);
    if (r.layout !== null) layoutCount.set(r.layout, (layoutCount.get(r.layout) ?? 0) + 1);
  }
  rents.sort((a, b) => a - b);
  areas.sort((a, b) => a - b);
  const quantile = (xs: readonly number[]) => (q: number) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] ?? 0;
  const layouts = [...layoutCount].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([code]) => code);
  return { rentYen: quantile(rents), floorAreaMm2: quantile(areas), layouts: layouts.length > 0 ? layouts : ["1K"] };
}

export type Scenario =
  | {
      readonly kind: "query";
      readonly id: string;
      readonly tier: Tier;
      readonly data: SynthKnobs;
      readonly shapeStore: "memory" | "file";
      readonly doubling: readonly number[];
      readonly queries: (n: number, cal: Calibration) => readonly Query[];
      readonly budgetMs: number;
      readonly oracle: OracleMode;
      readonly targets: Readonly<Record<string, Target>>;
    }
  | {
      readonly kind: "concurrency";
      readonly id: string;
      readonly tier: Tier;
      readonly data: SynthKnobs;
      readonly threads: readonly number[];
      readonly queries: (n: number, cal: Calibration) => readonly Query[];
      readonly durationMs: number;
      readonly budgetMs: number;
    }
  | { readonly kind: "ingest-docs"; readonly id: string; readonly tier: Tier; readonly spaces: readonly number[]; readonly docs: number }
  | { readonly kind: "ingest-building"; readonly id: string; readonly tier: Tier; readonly perFloor: number; readonly tops: readonly number[] }
  | { readonly kind: "ruleset-bump"; readonly id: string; readonly tier: Tier; readonly perFloor: number; readonly tops: readonly number[] }
  | { readonly kind: "change-ripple"; readonly id: string; readonly tier: Tier; readonly perFloor: number; readonly tops: readonly number[] };

const kindsOf = (group: string): string[] => Object.keys(SPACE_GROUP).filter((k) => SPACE_GROUP[k] === group);
const HABITABLE = kindsOf("habitable");
const KITCHEN = kindsOf("kitchen");

const and = (...of: Pred[]): Pred => ({ op: "and", of });
const or = (...of: Pred[]): Pred => ({ op: "or", of });
const not = (of: Pred): Pred => ({ op: "not", of });
const shape = (pattern: ShapePattern): Pred => ({ op: "shape", pattern });
const page = (id: string, where: Pred, extra: Partial<Pick<Query, "orderBy" | "offset" | "limit">> = {}): Query => ({
  id,
  where,
  orderBy: { field: "rentYen", dir: "asc" },
  offset: 0,
  limit: 20,
  ...extra,
});

const broad = (cal: Calibration): Pred =>
  and(
    { op: "in", field: "layout", values: cal.layouts.slice(0, 3) },
    { op: "range", field: "floorAreaMm2", min: cal.floorAreaMm2(0.5) },
    { op: "in", field: "dir8", values: ["SE", "S", "SW"] },
    { op: "hasAll", values: ["independent_vanity", "separate_bath_toilet"] },
    { op: "range", field: "rentYen", max: cal.rentYen(0.5) },
    { op: "range", field: "walkMin", max: 10 },
  );
export const orHeavy = (cal: Calibration): Pred =>
  or(
    and({ op: "in", field: "layout", values: cal.layouts.slice(1, 3) }, { op: "range", field: "walkMin", max: 5 }),
    and({ op: "hasAny", values: ["floor_heating", "dishwasher"] }, { op: "in", field: "dir8", values: ["S"] }),
    and({ op: "is", field: "topFloor", value: true }, { op: "range", field: "floorAreaMm2", min: cal.floorAreaMm2(0.9) }),
    not({ op: "known", field: "walkMin" }),
  );
const TOILET_OFF_LIVING = shape({ kind: "noLink", from: ["toilet"], to: [...HABITABLE, ...KITCHEN] });

export const attributeQueries = (n: number, cal: Calibration): Query[] => [
  page("A1-broad", broad(cal)),
  page(
    "A2-selective",
    and(
      { op: "in", field: "layout", values: [cal.layouts[Math.min(cal.layouts.length - 1, 5)]!] },
      { op: "range", field: "rentYen", max: cal.rentYen(0.05) },
      { op: "range", field: "walkMin", max: 3 },
    ),
  ),
  page("A3-all-match", and()),
  page("A4-no-match", { op: "range", field: "rentYen", max: -1 }),
  page("A5-half", { op: "range", field: "rentYen", max: cal.rentYen(0.714) }),
  page("A6-or-heavy", orHeavy(cal)),
  page("A7a-not-corner", not({ op: "is", field: "corner", value: true })),
  page("A7b-not-corner-or-unknown", or(not({ op: "is", field: "corner", value: true }), not({ op: "known", field: "corner" }))),
  page("A8-deep-page", and(), { orderBy: { field: "floorAreaMm2", dir: "desc" }, offset: Math.floor(n / 2) }),
];

export const FILTERED_DEEP_PAGE = "A9-or-heavy-deep-page";

export const filteredDeepPage = (cal: Calibration, matches: number): Query =>
  page(FILTERED_DEEP_PAGE, orHeavy(cal), { orderBy: { field: "rentYen", dir: "desc" }, offset: Math.floor(matches / 2) });

export const shapeQueries = (cal: Calibration): Query[] => [
  page("S1-toilet-off-living", TOILET_OFF_LIVING),
  page("S2-rooms-without-kitchen", shape({ kind: "reachAvoiding", targets: HABITABLE, avoid: KITCHEN })),
  page("S3-loop", shape({ kind: "cycle" })),
  page("C1-broad-and-shape", and(broad(cal), TOILET_OFF_LIVING)),
];

export const adversarialShapeQueries = (): Query[] => [
  page("S4-clique-3", shape({ kind: "clique", of: "western", size: 3 })),
  page("S5-clique-4", shape({ kind: "clique", of: "western", size: 4 })),
];

const REALISTIC: SynthKnobs = {
  n: 65_000_000,
  seed: 1,
  spacesMean: 20,
  spacesMax: 40,
  uniqueShapes: true,
  poolSize: 0,
  unknownRate: 0.3,
  extraDoorRate: 0.15,
};

const PROVISIONAL = (p99Ms: number): Target => ({ p99Ms, provisional: true });

export const SCENARIOS: readonly Scenario[] = [
  {
    kind: "query",
    id: "smoke",
    tier: "smoke",
    data: { ...REALISTIC, n: 200_000, spacesMean: 10 },
    shapeStore: "memory",
    doubling: [50_000, 100_000, 200_000],
    queries: (n, cal) => [...attributeQueries(n, cal), ...shapeQueries(cal), ...adversarialShapeQueries()],
    budgetMs: 10_000,
    oracle: "full",
    targets: {},
  },
  {
    kind: "query",
    id: "realistic-query",
    tier: "realistic",
    data: REALISTIC,
    shapeStore: "file",
    doubling: [4_000_000, 8_000_000, 16_000_000, 32_000_000, 65_000_000],
    queries: (n, cal) => [...attributeQueries(n, cal), ...shapeQueries(cal)],
    budgetMs: 30_000,
    oracle: "sample",
    targets: {
      "A1-broad": PROVISIONAL(50),
      "A2-selective": PROVISIONAL(50),
      "A6-or-heavy": PROVISIONAL(50),
      "S1-toilet-off-living": PROVISIONAL(1_000),
      "S2-rooms-without-kitchen": PROVISIONAL(1_000),
      "S3-loop": PROVISIONAL(1_000),
      "C1-broad-and-shape": PROVISIONAL(1_000),
    },
  },
  {
    kind: "query",
    id: "adversarial-query",
    tier: "adversarial",
    data: {
      ...REALISTIC,
      n: 8_000_000,
      spacesMean: 60,
      spacesMax: 1_000,
      unknownRate: 0.5,
      extraDoorRate: 0.4,
      manySameKind: { kind: "western", count: 30, share: 0.2 },
    },
    shapeStore: "file",
    doubling: [1_000_000, 2_000_000, 4_000_000, 8_000_000],
    queries: (n, cal) => [
      ...attributeQueries(n, cal).filter((q) => q.id === "A5-half" || q.id === "A6-or-heavy"),
      ...shapeQueries(cal),
      ...adversarialShapeQueries(),
    ],
    budgetMs: 10_000,
    oracle: "sample",
    targets: {},
  },
  {
    kind: "concurrency",
    id: "realistic-concurrency",
    tier: "realistic",
    data: { ...REALISTIC, n: 16_000_000 },
    threads: [1, 16, 100],
    queries: (n, cal) => [...attributeQueries(n, cal).filter((q) => q.id === "A1-broad" || q.id === "A2-selective"), ...shapeQueries(cal).slice(0, 1)],
    durationMs: 20_000,
    budgetMs: 30_000,
  },
  { kind: "ingest-docs", id: "ingest-docs", tier: "realistic", spaces: [8, 40, 200], docs: 100 },
  { kind: "ingest-building", id: "ingest-building", tier: "realistic", perFloor: 20, tops: [5, 10, 20, 40, 80] },
  { kind: "ruleset-bump", id: "ruleset-bump", tier: "realistic", perFloor: 20, tops: [5, 10, 20, 40] },
  { kind: "change-ripple", id: "change-ripple", tier: "realistic", perFloor: 20, tops: [5, 10, 20, 40] },
];
