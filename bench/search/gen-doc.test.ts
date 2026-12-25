import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { build, type Document, evaluate, validate } from "../../src/core/index.ts";
import { type GenKnobs, generateDocument, generateLayout, layoutShape } from "./gen-doc.ts";
import { ingestDocument } from "./ingest.ts";
import { FEATURES, Rng } from "./model.ts";

const base = { habitableShare: 0.5, extraDoorRate: 0.2, unknownRate: 0.1 };
const PRESETS: { name: string; seeds: number; knobs: GenKnobs }[] = [
  { name: "spaces 6", seeds: 20, knobs: { ...base, spaces: 6 } },
  { name: "spaces 8", seeds: 110, knobs: { ...base, spaces: 8 } },
  { name: "spaces 9, no unknowns, many doors", seeds: 50, knobs: { ...base, spaces: 9, unknownRate: 0, extraDoorRate: 0.8 } },
  { name: "spaces 40", seeds: 70, knobs: { ...base, spaces: 40, habitableShare: 0.7 } },
  { name: "spaces 200", seeds: 6, knobs: { ...base, spaces: 200, habitableShare: 0.3, unknownRate: 0.3 } },
  { name: "spaces 60, 30 western on one hallway", seeds: 24, knobs: { ...base, spaces: 60, manySameKind: { kind: "western", count: 30 } } },
  { name: "spaces 45, 31 closets on one hallway", seeds: 20, knobs: { ...base, spaces: 45, extraDoorRate: 0, manySameKind: { kind: "closet", count: 31 } } },
];

const errorsOf = (doc: Document) => validate(doc).items.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.message}`);

describe("generated documents", () => {
  it("covers 300 seeds", () => expect(PRESETS.reduce((n, p) => n + p.seeds, 0)).toBe(300));

  for (const { name, seeds, knobs } of PRESETS) {
    it(`${name}: no validation error, ${knobs.spaces} spaces, one unit with a rent listing`, () => {
      for (let seed = 1; seed <= seeds; seed++) {
        const doc = generateDocument(knobs, new Rng(seed));
        expect(errorsOf(doc), `seed ${seed}`).toEqual([]);
        const buildings = doc.buildings as readonly { units: unknown[]; unit_types: { levels: { spaces: unknown[] }[] }[] }[];
        expect(buildings).toHaveLength(1);
        expect(buildings[0]!.units).toHaveLength(1);
        expect(buildings[0]!.unit_types[0]!.levels[0]!.spaces).toHaveLength(knobs.spaces);
      }
    });
  }

  it("ingests with a shape of spaces + 1 nodes, every comb room on one hallway, and the layout shape", () => {
    for (const { knobs } of PRESETS.filter((p) => p.knobs.spaces <= 60)) {
      for (let seed = 1; seed <= 4; seed++) {
        const records = ingestDocument(generateDocument(knobs, new Rng(seed)), 7);
        expect(records).toHaveLength(1);
        const r = records[0]!;
        expect(r.id).toBe(7);
        expect(r.shape.kinds).toHaveLength(knobs.spaces + 1);
        expect(r.shape.kinds[0]).toBe("exterior");
        expect(r.shape).toEqual(layoutShape(generateLayout(knobs, new Rng(seed))));
        expect(r.floorAreaMm2).toBeGreaterThan(0);
        expect(r.rentYen).not.toBeNull();
        expect(r.walkMin).not.toBeNull();
        expect(r.features).toContain("ventilation_24h");
        if (knobs.manySameKind !== undefined) {
          const { kind, count } = knobs.manySameKind;
          const doorsOf = (hall: number) => new Set(r.shape.links.flatMap(([x, y]) => (x === hall && r.shape.kinds[y!] === kind ? [y!] : y === hall && r.shape.kinds[x!] === kind ? [x!] : [])));
          const best = Math.max(...r.shape.kinds.flatMap((k, i) => (k === "hallway" ? [doorsOf(i).size] : [])));
          expect(best).toBe(count);
        }
      }
    }
  });

  it("leaves a fact unknown when unknownRate is 1 and keeps it when 0", () => {
    const unknown = ingestDocument(generateDocument({ ...base, spaces: 12, unknownRate: 1 }, new Rng(3)), 0)[0]!;
    expect(unknown.corner).toBeNull();
    const known = ingestDocument(generateDocument({ ...base, spaces: 12, unknownRate: 0 }, new Rng(3)), 0)[0]!;
    expect(known.corner).not.toBeNull();
    expect(known.dir8).not.toBeNull();
  });

  it("varies the unit values across seeds", () => {
    const records = Array.from({ length: 40 }, (_, s) => ingestDocument(generateDocument({ ...base, spaces: 12 }, new Rng(s + 1)), s)[0]!);
    expect(new Set(records.map((r) => r.dir8)).size).toBeGreaterThan(2);
    expect(new Set(records.map((r) => r.layout)).size).toBeGreaterThan(1);
    expect(new Set(records.flatMap((r) => r.features)).size).toBeGreaterThan(8);
    expect(records.every((r) => r.features.every((f) => FEATURES.includes(f)))).toBe(true);
  });

  it("rejects knobs it cannot honour", () => {
    expect(() => generateLayout({ ...base, spaces: 5 }, new Rng(1))).toThrow();
    expect(() => generateLayout({ ...base, spaces: 20, manySameKind: { kind: "western", count: 20 } }, new Rng(1))).toThrow();
    expect(() => generateLayout({ ...base, spaces: 50, manySameKind: { kind: "elevator", count: 5 } }, new Rng(1))).toThrow();
  });
});

const EXAMPLES = "spec/examples";
const exampleFiles = [
  ...readdirSync(EXAMPLES)
    .filter((f) => f.endsWith(".yaml") && !f.endsWith(".src.yaml") && !f.endsWith(".changes.yaml"))
    .map((f) => ({ path: join(EXAMPLES, f), build: join(EXAMPLES, "build", f.replace(/\.yaml$/, ".build.yaml")) })),
  ...readdirSync(join(EXAMPLES, "build"))
    .filter((f) => f.endsWith(".resolved.yaml"))
    .map((f) => ({ path: join(EXAMPLES, "build", f), build: join(EXAMPLES, "build", f.replace(/\.resolved\.yaml$/, ".build.yaml")) })),
];

interface RefUnit {
  unit: string;
  layout: { habitable: number; code: string | null };
  area: { floor_area_mm2: number };
  facing: { dir8: string } | null;
  corner: { value: boolean | null };
  floors: { storeys: { number: number }[]; top_floor: boolean | null };
  spaces: { space: string; kind: string }[];
  connections: { between: string[] }[];
  features: { code: string; status?: string }[];
}

describe("ingestDocument on the spec examples", () => {
  it("finds the examples", () => expect(exampleFiles.length).toBeGreaterThanOrEqual(7));

  it.each(exampleFiles)("$path", ({ path, build: buildPath }) => {
    const result = evaluate(path, { readFile: (p) => (p === path ? readFileSync(p) : undefined) });
    if (!result.ok) throw result.error;
    const records = ingestDocument(result.doc, 100);
    const reference = (parseYaml(readFileSync(buildPath, "utf8")) as { units: RefUnit[] }).units;
    expect(records).toHaveLength(reference.length);
    const ours = build(result.doc);
    expect(ours.ok).toBe(true);
    records.forEach((r, i) => {
      const ref = reference[i]!;
      expect(r.id).toBe(100 + i);
      expect(r.layout).toBe(ref.layout.code);
      expect(r.habitable).toBe(ref.layout.habitable);
      expect(r.floorAreaMm2).toBe(ref.area.floor_area_mm2);
      expect(r.dir8).toBe(ref.facing?.dir8 ?? null);
      expect(r.corner).toBe(ref.corner.value);
      expect(r.topFloor).toBe(ref.floors.top_floor);
      expect(r.floor).toBe(ref.floors.storeys[0]?.number ?? null);
      expect(r.shape.kinds).toEqual(["exterior", ...ref.spaces.map((s) => s.kind)]);
      expect(r.shape.links).toHaveLength(ref.connections.length);
      const index = new Map(ref.spaces.map((s, k) => [s.space, k + 1]));
      const links = ref.connections.map((c) => c.between.map((n) => index.get(n) ?? 0));
      expect(r.shape.links.map((l) => [...l])).toEqual(links);
      const installed = ref.features.filter((f) => f.status === undefined || f.status === "installed").map((f) => f.code);
      expect([...r.features].sort()).toEqual([...new Set(installed)].sort());
    });
  });

  it("takes rent and walking time from the listing of the target unit only", () => {
    const path = join(EXAMPLES, "minimal_1k.yaml");
    const result = evaluate(path, { readFile: (p) => readFileSync(p) });
    if (!result.ok) throw result.error;
    const [target, other] = ingestDocument(result.doc, 0);
    expect(target).toMatchObject({ rentYen: 58000, walkMin: 9, layout: "1K", habitable: 1, dir8: "S", corner: true, floor: 1 });
    expect(other).toMatchObject({ rentYen: null, walkMin: null, corner: null });
  });

  it("throws on a document with a validation error", () => {
    const result = evaluate(join(EXAMPLES, "minimal_1k.yaml"), { readFile: (p) => readFileSync(p) });
    if (!result.ok) throw result.error;
    expect(() => ingestDocument({ ...result.doc, madori: "9.9" }, 0)).toThrow(/invalid document/);
  });
});
