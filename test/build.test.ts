import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import buildAdapter, { rulesetWith } from "../scripts/adapters/build.ts";
import { toData } from "../scripts/adapters/validate.ts";
import { compareResult, type Fixture, parseDivergences, parseFixture, type ValueObject } from "../scripts/lib/fixtures.ts";
import type { Data } from "../src/core/data/index.ts";
import { type BuildOutput, build, evaluate, type Ruleset } from "../src/core/index.ts";
import bundled from "../src/core/generated/ruleset-jp-fair-display.json" with { type: "json" };
import { buildModel } from "../src/core/validate/model.ts";

// ES modules cannot be spied on in place, so the module is replaced by one whose buildModel counts calls.
vi.mock("../src/core/validate/model.ts", async (importOriginal) => {
  const actual = await importOriginal<{ buildModel: typeof buildModel }>();
  return { ...actual, buildModel: vi.fn(actual.buildModel) };
});

const DIR = "conformance/fixtures/build";
const listed = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));

function load(name: string): Fixture {
  return parseFixture(`build/${name}.json`, readFileSync(`${DIR}/${name}.json`, "utf8"));
}

type Obj = { [key: string]: Data };

// A fixture's document as the builder receives it (integers are bigint), free to modify.
function doc(name: string): Obj {
  return toData((load(name).input as ValueObject).doc!) as Obj;
}

const at = (d: Obj, ...path: (string | number)[]): Obj =>
  path.reduce<Obj>((x, k) => (x as unknown as Record<string | number, Obj>)[k]!, d);

function run(d: Obj, ruleset?: Ruleset): BuildOutput {
  const r = build(d, ruleset === undefined ? {} : { ruleset });
  if (!r.ok) throw new Error(`rejected: ${r.items.map((i) => `${i.code} ${i.message}`).join("; ")}`);
  return r.result;
}

// The build of a fixture's input, ruleset overrides included.
function built(name: string): BuildOutput {
  const input = load(name).input as ValueObject;
  return run(toData(input.doc!) as Obj, rulesetWith(input.ruleset_params));
}

const codes = (out: BuildOutput) => [...new Set(out.issues.map((i) => i.code))].sort();
const level = (d: Obj) => at(d, "buildings", 0, "unit_types", 0, "levels", 0);
const space = (out: BuildOutput, unit: number, id: string) => out.units[unit]!.spaces.find((s) => s.space === id)!;

describe("build fixtures (S69)", () => {
  const names = readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => f.slice(0, -5));

  it("covers every recorded build", () => expect(names.length).toBeGreaterThanOrEqual(64));

  it.each(names.filter((n) => !listed.has(`build/${n}.json`)))("%s", (name) => {
    const fixture = load(name);
    expect(compareResult(fixture, buildAdapter(fixture.input))).toMatchObject({ match: true });
  });
});

describe("areas (S56, S58, S59)", () => {
  it("rounds an area whose doubled shoelace value is odd half up", () => {
    // Kitchen b(2730,0) c(4551,0) d(4551,3641) e(2730,3640): 1821 × (3640 + 3641) / 2 = 6629350.5 mm².
    const d = doc("example-minimal_1k");
    Object.assign(level(d).nodes as Obj, { c: [4551n, 0n], d: [4551n, 3641n] });
    expect(space(run(d), 0, "kitchen").area_mm2).toBe(6629351);
  });

  it("excludes lofts and voids from the floor area, and counts them as excluded", () => {
    const out = built("example-apartment");
    const u = out.units[0]!;
    const loft = space(out, 0, "loft");
    expect(loft.counted_in_floor_area).toBe(false);
    expect(u.area.excluded_mm2).toBe(loft.area_mm2);
    expect(u.area.floor_area_mm2).toBe(
      u.spaces.filter((s) => s.counted_in_floor_area).reduce((a, s) => a + s.area_mm2, 0),
    );

    const cottage = built("example-cottage").units[0]!;
    const voids = cottage.spaces.filter((s) => s.kind === "void");
    expect(voids.length).toBeGreaterThan(0);
    expect(voids.every((s) => !s.counted_in_floor_area)).toBe(true);
  });

  it("joins a wall whose thickness changes along a straight line with a step (SPEC 9.2 item 3)", () => {
    // The room's south wall a-b is split at m(1365,0): 150 mm thick to the west, 250 mm to the east.
    // Interior: x 75..2680, y 75..3565, minus the step x 1365..2680, y 75..125.
    const d = doc("example-minimal_1k");
    const lv = level(d);
    (lv.nodes as Obj).m = [1365n, 0n];
    const edges = lv.edges as Obj[];
    const ab = edges.findIndex((e) => e.id === "w_ab");
    edges.splice(
      ab,
      1,
      { id: "w_am", from: "a", to: "m", kind: "wall", wall: { thickness_mm: 150n, beyond: "outdoor" } },
      { id: "w_mb", from: "m", to: "b", kind: "wall", wall: { thickness_mm: 250n, beyond: "outdoor" } },
    );
    (at(lv, "spaces", 0) as Obj).boundary = ["a", "m", "b", "e", "f"];
    Object.assign(at(lv, "openings", 0), { edge: "w_mb", offset_mm: 100n, width_mm: 1000n });
    expect(space(run(d), 0, "room").inner_area_mm2).toBe(2605 * 3490 - 1315 * 50);
  });

  it("leaves the net interior area out with DRV-01 when a wall thickness is unknown", () => {
    const d = doc("example-minimal_1k");
    delete ((level(d).edges as Obj[]).find((e) => e.id === "w_fa")!.wall as Obj).thickness_mm;
    const out = run(d);
    expect(space(out, 0, "room").inner_area_mm2).toBeNull();
    expect(space(out, 0, "kitchen").inner_area_mm2).toBe((1820 - 125) * (3640 - 150));
    expect(out.units[0]!.area.inner_floor_area_mm2).toBeNull();
    expect(codes(out)).toContain("DRV-01");
  });
});

describe("madori notation (S61)", () => {
  it.each([
    ["case-build-dk_threshold_exact", "1DK"],
    ["case-build-dk_threshold_below", "1K"],
    ["case-build-service_room_one", "1LDK+S"],
    ["case-build-service_room_two", "1LDK+2S"],
  ])("%s is %s", (name, code) => expect(built(name).units[0]!.layout.code).toBe(code));

  it("reports DRV-03 only when the kitchen is downgraded", () => {
    expect(codes(built("case-build-dk_threshold_exact"))).not.toContain("DRV-03");
    expect(codes(built("case-build-dk_threshold_below"))).toContain("DRV-03");
  });

  it("has no notation and reports DRV-02 without habitable rooms", () => {
    const out = built("test_build-0007");
    expect(out.units[0]!.layout).toMatchObject({ habitable: 0, code: null });
    expect(codes(out)).toContain("DRV-02");
  });
});

describe("facing (S62, S93, S94, S95)", () => {
  it.each([
    ["case-build-bearing_boundary_22_5", 22.5, "NE"],
    ["case-build-bearing_22_46", 22.5, "N"],
    ["case-build-bearing_22_44", 22.4, "N"],
    ["case-build-bearing_boundary_67_5", 67.5, "E"],
    ["case-build-bearing_boundary_337_5", 337.5, "N"],
    ["case-build-bearing_337_46", 337.5, "NW"],
    ["case-build-bearing_half_tenth_up", 0.1, "N"],
    ["case-build-bearing_359_95", 360, "N"],
  ])("%s faces %s degrees, %s", (name, bearing, dir) => {
    expect(built(name).units[0]!.facing).toMatchObject({ bearing_deg: bearing, dir8: dir });
  });

  it.each([
    ["case-build-facing_equal_width_first_id", "win_a"],
    ["case-build-facing_equal_width_later_id", "win_south"],
    ["case-build-facing_wider_window", "win_z"],
    ["case-build-facing_kitchen_window_first", "win_k"],
    ["case-build-facing_largest_room", "win_south"],
    ["case-build-facing_balcony_only_window", "win_south"],
    ["case-build-facing_room_to_balcony_window", "win_fa"],
  ])("%s is decided by %s", (name, opening) => {
    expect(built(name).units[0]!.facing!.opening).toBe(opening);
  });

  it("reflects mirroring and north in the bearing", () => {
    const out = built("case-build-bearing_mirrored_north");
    expect(out.units.map((u) => [u.facing!.bearing_deg, u.facing!.dir8])).toEqual([
      [90, "E"],
      [240, "SW"],
    ]);
  });
});

describe("daylight (S63)", () => {
  it("skips the check with DRV-04 when a window height is unknown", () => {
    expect(codes(built("test_build-0008"))).toEqual(["DRV-04"]);
  });

  it("reports DRV-05 below the daylight ratio, not at it", () => {
    expect(codes(built("test_build-0009"))).toEqual(["DRV-05"]);
    expect(codes(built("case-build-ruleset_daylight_ratio_exact"))).toEqual([]);
  });
});

describe("beyond walls, corner units, top floors (S64, S65, S96, S97)", () => {
  it("derives what lies beyond the walls of placed units", () => {
    const u201 = built("example-apartment").units[0]!;
    expect(new Set(u201.beyond.map((b) => b.source))).toEqual(new Set(["derived"]));
    expect(new Set(u201.beyond.map((b) => b.value))).toEqual(new Set(["outdoor", "other_unit", "common_area"]));
  });

  it("marks corner units and top floors in a mansion", () => {
    const units = built("example-build.mansion.resolved").units;
    const floor = (u: (typeof units)[number]) => u.floors.storeys[0]!.number;
    expect(units.some((u) => u.corner.value === true)).toBe(true);
    expect(units.some((u) => u.corner.value === false)).toBe(true);
    expect(units.some((u) => u.floors.top_floor)).toBe(true);
    expect(units.every((u) => u.floors.top_floor === (floor(u) === 10))).toBe(true);
  });

  it("finds common_area only in the common spaces of the building floor (SPEC 9.6)", () => {
    // A terrace (an outdoor space) on bf2 along the west walls of u201 (x = 0, y 0..7280).
    const d = doc("example-apartment");
    const bf2 = at(d, "buildings", 0, "floors", 0);
    Object.assign(bf2.nodes as Obj, { t1: [-1000n, 0n], t2: [0n, 0n], t4: [-1000n, 7280n] });
    const railing = (id: string, from: string, to: string) => ({ id, from, to, kind: "railing" });
    (bf2.edges as Obj[]).push(railing("t12", "t1", "t2"), railing("t2c1", "t2", "c1"), railing("c1t4", "c1", "t4"), railing("t41", "t4", "t1"));
    (bf2.spaces as Obj[]).push({ id: "terrace", kind: "terrace", boundary: ["t1", "t2", "c1", "t4"] });
    const west = run(d).units[0]!.beyond.filter((b) => ["e_ea", "e_ef", "e_fh", "e_hl"].includes(b.edge));
    expect(west.map((b) => [b.edge, b.value])).toEqual([
      ["e_ea", "outdoor"],
      ["e_ef", "outdoor"],
      ["e_fh", "outdoor"],
      ["e_hl", "outdoor"],
    ]);
  });

  it("tests other units' spaces with their holes (SPEC 9.6)", () => {
    // Unit ring's room (0..3000 square) has a hole (1000..2000 square); unit box (a 500 mm square)
    // stands in the middle of the hole, so 2 mm beyond each of its walls is in the hole, not in ring.
    const d = doc("example-apartment");
    const b = at(d, "buildings", 0);
    const square = (id: string, n: number, holeFrom?: number, holeTo?: number): Obj => {
      const nodes: Obj = { a: [0n, 0n], b: [BigInt(n), 0n], c: [BigInt(n), BigInt(n)], d: [0n, BigInt(n)] };
      const wall = (from: string, to: string) => ({ id: `w_${from}${to}`, from, to, kind: "wall", wall: { thickness_mm: 100n } });
      const edges = [wall("a", "b"), wall("b", "c"), wall("c", "d"), wall("d", "a")];
      const room: Obj = { id: "room", kind: "western", boundary: ["a", "b", "c", "d"] };
      if (holeFrom !== undefined && holeTo !== undefined) {
        const [lo, hi] = [BigInt(holeFrom), BigInt(holeTo)];
        Object.assign(nodes, { p: [lo, lo], q: [hi, lo], r: [hi, hi], s: [lo, hi] });
        edges.push(wall("p", "q"), wall("q", "r"), wall("r", "s"), wall("s", "p"));
        room.holes = [["p", "q", "r", "s"]];
      }
      return { id, levels: [{ id: "lv", name: "1F", kind: "storey", order: 0n, default_ceiling_height_mm: 2400n, nodes, edges, spaces: [room] }] };
    };
    (b.unit_types as Obj[]).push(square("type_ring", 3000, 1000, 2000), square("type_box", 500));
    const place = (id: string, type: string, x: number, y: number) => ({
      id,
      type,
      mirror: false,
      placement: { floor: "bf2", origin: [BigInt(x), BigInt(y)], rotation_deg: 0n },
    });
    (b.units as Obj[]).push(place("ring", "type_ring", 0, 10000), place("box", "type_box", 1250, 11250));
    const out = run(d);
    const box = out.units[out.units.length - 1]!;
    expect(box.beyond.map((x) => x.value)).toEqual(["outdoor", "outdoor", "outdoor", "outdoor"]);
  });

  it("takes corner and beyond from the input without building floors", () => {
    const out = built("case-build-corner_input_kept");
    expect(out.units.map((u) => u.corner)).toEqual([
      { value: false, source: "input" },
      { value: true, source: "input" },
    ]);
    expect(out.units[0]!.beyond.find((b) => b.edge === "w_ef")).toMatchObject({ value: "outdoor", source: "input" });
    expect(built("case-build-corner_input_missing").units[0]!.corner).toEqual({ value: null, source: "input" });
  });

  it.each([
    ["case-build_corner-length_1820_1820", true],
    ["case-build_corner-length_1820_1819", false],
    ["case-build_corner-angle_60", true],
    ["case-build_corner-angle_59", false],
    ["case-build_corner-wrap_350_10", false],
    ["case-build_corner-wrap_330_30", true],
    ["case-build_corner-exposure_bin_0_4", true],
    ["case-build_corner-exposure_bin_0_6", false],
    ["case-build_corner-rotated_placement", true],
  ])("%s: corner %s", (name, corner) => expect(built(name).units[0]!.corner.value).toBe(corner));

  it("sums exposed lengths per bearing rounded to whole degrees", () => {
    const exposures = (name: string) => {
      const c = built(name).units[0]!.corner;
      return c.source === "derived" ? c.exposures : [];
    };
    expect(exposures("case-build_corner-exposure_bin_0_4")).toEqual([
      { bearing_deg: 90, length_mm: 1827 },
      { bearing_deg: 180, length_mm: 2000 },
    ]);
    expect(exposures("case-build_corner-exposure_bin_0_6").map((e) => e.bearing_deg)).toEqual([90, 180, 181]);
  });
});

describe("features and connections (S66, S67)", () => {
  it("does not count absent equipment and lists left-behind equipment apart", () => {
    const has = (name: string) => built(name).units[0]!.features.some((f) => f.code === "ventilation_24h");
    expect(has("example-minimal_1k")).toBe(true);
    expect(has("case-build-feature_absent")).toBe(false);
    expect(has("case-build-feature_left_behind")).toBe(false);
    expect(built("case-build-feature_left_behind").units[0]!.left_behind).toEqual(["vent24"]);
  });

  it("sums aircon quantities per status", () => {
    const aircon = built("case-build-feature_aircon_count").units[0]!.features.filter((f) => f.code === "aircon");
    expect(aircon).toEqual([
      { code: "aircon", count: 1, status: "ready" },
      { code: "aircon", count: 2 },
      { code: "aircon", count: 1, status: "optional" },
    ]);
  });

  it("lists a left-behind fixture apart from the features (SPEC 9.7)", () => {
    const d = doc("example-minimal_1k");
    const hob = (level(d).fixtures as Obj[]).find((f) => f.id === "hob")!;
    hob.status = "left_behind";
    const u = run(d).units[0]!;
    expect(u.features.map((f) => f.code)).not.toContain("ih_cooktop");
    expect(u.left_behind).toEqual(["hob"]);
  });

  it("connects the spaces on both sides of doors and virtual edges, not windows", () => {
    expect(built("example-minimal_1k").units[0]!.connections).toEqual([
      { via: "door_room", kind: "door", between: ["room", "kitchen"] },
      { via: "door_entrance", kind: "door", between: ["kitchen", "exterior"] },
    ]);
    const virtual = built("example-1r").units[0]!.connections.filter((c) => c.kind === "virtual");
    expect(virtual.map((c) => c.via)).toEqual(["f1_e13", "f1_e16", "f1_e18"]);
  });
});

describe("ruleset (S68, S81)", () => {
  it("records the ruleset id and version", () => {
    expect(built("example-minimal_1k").build.ruleset).toEqual({ id: "jp-fair-display", version: "1.1" });
    expect(built("example-minimal_1k").build.generator.name).toBe("madori-ts");
  });

  it("reads every threshold from the ruleset argument", () => {
    const params = (p: Record<string, unknown>): Ruleset => ({ ...bundled, params: { ...bundled.params, ...p } });
    const base = () => doc("example-minimal_1k");
    const apartment = () => doc("example-apartment");
    const u0 = (out: BuildOutput) => out.units[0]!;
    expect(codes(run(base(), params({ daylight_ratio: [1, 3] })))).toContain("DRV-05");
    expect(u0(run(base(), params({ dk_min_jo_tenths: { single: 40, multi: 60 } }))).layout.code).toBe("1K");
    expect(u0(run(base(), params({ tatami_mm2: 1650000 }))).spaces[0]!.jo).toBe(6);
    expect(u0(run(apartment(), params({ excluded_from_floor_area: [] }))).area.excluded_mm2).toBe(0);
    expect(u0(run(apartment(), params({ corner_min_exposure_mm: 100000 }))).corner.value).toBe(false);
    expect(u0(run(apartment(), params({ corner_min_angle_deg: 91 }))).corner.value).toBe(false);
    expect(u0(run(apartment())).corner.value).toBe(true);
  });
});

describe("non-conformant documents (S82)", () => {
  it("rejects a document with a validation error and returns the errors", () => {
    const d = doc("example-minimal_1k");
    (at(level(d), "openings", 0) as Obj).edge = "nope";
    const r = build(d);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.items.length).toBeGreaterThan(0);
      expect(r.items.every((i) => i.severity === "error")).toBe(true);
    }
  });

  it("builds a document with only warnings and keeps them in the issues", () => {
    expect(codes(built("case-build-build_with_warning_only"))).toContain("EDG-02");
  });
});

describe("numbers beyond a double reach build exactly (exact-literals S5)", () => {
  // Numerator and denominator both exceed 2^1024, so dividing their doubles would give NaN.
  const longThird = `0.${"3".repeat(320)}`;
  const built = (northDeg: string) => {
    const text = readFileSync("spec/examples/minimal_1k.yaml", "utf8").replace("north_deg: 0, corner: true", `north_deg: ${northDeg}, corner: true`);
    const r = evaluate("m.yaml", { readFile: (p) => (p === "m.yaml" ? new TextEncoder().encode(text) : undefined) });
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    const b = build(r.doc);
    if (!b.ok) throw new Error(JSON.stringify(b.items));
    return JSON.stringify(b.result, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  };

  it("derives finite values from a north_deg whose rational exceeds the double range, as from its nearest double", () => {
    const exact = built(longThird);
    expect(exact).not.toContain("NaN");
    expect(exact).toBe(built("0.3333333333333333"));
  });
});

describe("the building model (layer-order S8)", () => {
  const modelsBuilt = (f: () => void) => {
    vi.mocked(buildModel).mockClear();
    f();
    return vi.mocked(buildModel).mock.calls.length;
  };

  it("is computed once for one build call", () => {
    expect(modelsBuilt(() => run(doc("case-build-build_with_warning_only")))).toBe(1);
  });

  it("is not computed for a document the schema stage rejects", () => {
    expect(modelsBuilt(() => expect(build({ madori: "1.0" }).ok).toBe(false))).toBe(0);
  });

  it("is computed once when evaluating a document with rules", () => {
    const mansion = "spec/examples/mansion.src.yaml";
    expect(readFileSync(mansion, "utf8")).toMatch(/^rules:/m);
    const evaluated = () => expect(evaluate(mansion, { readFile: (p) => readFileSync(p) }).ok).toBe(true);
    expect(modelsBuilt(evaluated)).toBe(1);
  });
});
