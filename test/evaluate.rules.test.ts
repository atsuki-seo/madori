import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import evaluateAdapter, { fileReader } from "../scripts/adapters/evaluate.ts";
import { compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { parseSource, sourceToData } from "../src/core/evaluate/load.ts";
import { type Data, type DataMap, evaluate, type EvalResult, validate } from "../src/core/index.ts";

const encoder = new TextEncoder();
const MANSION = "spec/examples/mansion.src.yaml";
const HOUSE = "spec/examples/house.yaml";
const RULES_BLOCK = /^rules:\n[\s\S]*?(?=^listing:)/m;

function fromDisk(p: string): Uint8Array | undefined {
  try {
    return readFileSync(p);
  } catch {
    return undefined;
  }
}

// Evaluates `entry` with its text replaced by `text`; other files (libraries) come from disk.
function run(entry: string, text: string): EvalResult {
  return evaluate(entry, { readFile: (p) => (p === entry ? encoder.encode(text) : fromDisk(p)) });
}

function ok(entry: string, text: string): DataMap {
  const r = run(entry, text);
  if (!r.ok) throw new Error(`${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return r.doc;
}

function fail(entry: string, text: string): { code: string; path: (string | number)[] } {
  const r = run(entry, text);
  if (r.ok) throw new Error("expected an evaluation error");
  return { code: r.error.code, path: [...r.error.path] };
}

const mansionText = readFileSync(MANSION, "utf8");
const mansion = (rules: string) => mansionText.replace(RULES_BLOCK, `rules:\n${rules}\n`);
const houseText = readFileSync(HOUSE, "utf8");
const house = (rules: string) => `${houseText}\nrules:\n${rules}\n`;

// One rule adding a light to the mansion's level `lv`, with extra fields in the light.
const light = (id: string, when: string, extra = "") =>
  `  - {id: ${id}, when: '${when}', add: [{level: lv, equipment: [{id: l_${id}, type: light, mount: {kind: space, space: room}${extra}}]}]}`;

const buildingsOf = (d: DataMap) => d.buildings as readonly DataMap[];
const typeIds = (d: DataMap) => buildingsOf(d).flatMap((b) => (b.unit_types as readonly DataMap[]).map((t) => t.id));
const unitTypes = (d: DataMap) =>
  Object.fromEntries(buildingsOf(d).flatMap((b) => (b.units as readonly DataMap[]).map((u) => [u.id, u.type])));
const rulesApplied = (d: DataMap) => (d.provenance as DataMap).rules_applied;

const fixtureDir = "conformance/fixtures/evaluate";
const usesRules = (file: string) => {
  const fixture = JSON.parse(readFileSync(join(fixtureDir, file), "utf8")) as { input: { entry: string; files: Record<string, string> } };
  return /^rules:/m.test(fixture.input.files[fixture.input.entry]!);
};
const ruleFixtures = readdirSync(fixtureDir)
  .filter((f) => f.endsWith(".json") && usesRules(f))
  .sort();
const diverged = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));

describe("evaluate fixtures with rules (S36-S42, S85, S89, S101)", () => {
  it("are the 27 recorded cases", () => expect(ruleFixtures).toHaveLength(27));
  it.each(ruleFixtures)("%s", (file) => {
    const id = `evaluate/${file}`;
    const fixture = parseFixture(id, readFileSync(join(fixtureDir, file), "utf8"));
    const verdict = compareResult(fixture, evaluateAdapter(fixture.input));
    if (diverged.has(id)) expect(verdict.match).toBe(false);
    else expect(verdict.match ? "match" : verdict.reason).toBe("match");
  });
});

describe("mansion.src.yaml (S36, S41, S42)", () => {
  const out = ok(MANSION, mansionText);

  it("evaluates to mansion.resolved.yaml except the evaluator name", () => {
    const expected = sourceToData(parseSource(readFileSync("spec/examples/build/mansion.resolved.yaml"), []), []) as DataMap;
    const strip = (d: DataMap): Data => ({ ...d, provenance: { ...(d.provenance as DataMap), evaluator: null } });
    expect(strip(out)).toEqual(strip(expected));
  });

  it("splits the one written type into the corner and top-floor corner types", () => {
    expect(typeIds(out)).toEqual(["type_1k", "type_1k__corner_outlet", "type_1k__corner_outlet__top_dryer"]);
    const types = unitTypes(out);
    expect(types.u201).toBe("type_1k__corner_outlet");
    expect(types.u202).toBe("type_1k");
    expect(types.u1001).toBe("type_1k__corner_outlet__top_dryer");
  });
});

describe("condition facts (S36, S101)", () => {
  // Each rule reads one fact; the units it matches show the fact's value per unit.
  const facts = ok(
    MANSION,
    mansion(
      [
        light("corner", "=unit.corner"),
        light("top", "=unit.top_floor"),
        light("floor", "=unit.floor == 3"),
        light("facing", '=unit.facing == "S"'),
        light("area", "=unit.floor_area_mm2 > 26000000"),
        light("layout", '=unit.layout == "1K"'),
        light("room", '=unit.room_number == "704"'),
        light("mirror", "=unit.mirror and unit.floor == 2"),
        light("type", '=unit.type == "type_1k" and unit.floor == 9'),
        light("floors", "=building.floors_above == 10 and unit.floor == 5 and unit.mirror"),
        light("kind", '=building.kind == "mansion" and unit.room_number == "1010"'),
      ].join("\n"),
    ),
  );
  const applied = rulesApplied(facts) as { [id: string]: string[] };
  const row = (f: number, ns: number[]) => ns.map((n) => `u${f}${String(n).padStart(2, "0")}`);
  const all = Array.from({ length: 9 }, (_, i) => row(i + 2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).flat();

  it.each([
    ["corner", Array.from({ length: 9 }, (_, i) => `u${i + 2}01`)],
    ["top", row(10, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    ["floor", row(3, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    ["facing", all],
    ["area", all],
    ["layout", all],
    ["room", ["u704"]],
    ["mirror", row(2, [2, 4, 6, 8, 10])],
    ["type", row(9, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    ["floors", row(5, [2, 4, 6, 8, 10])],
    ["kind", ["u1010"]],
  ])("%s", (rule, units) => expect(applied[rule]).toEqual(units));
});

describe("layer separation (S37)", () => {
  it("rejects a rule on orientation that adds openings (EVL-10)", () => {
    const rules = `  - {id: south, when: '=unit.facing == "S"', add: [{level: lv, openings: []}]}`;
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-10", path: ["rules", 0] });
  });

  it("checks every addition of the rule", () => {
    const adds = `  - {id: s, when: '=unit.mirror or unit.facing == "S"', add: [{level: lv, equipment: []}, {level: lv, openings: []}]}`;
    expect(fail(MANSION, mansion(adds))).toEqual({ code: "EVL-10", path: ["rules", 0] });
  });

  it("allows openings on facts not computed from openings", () => {
    const rules = `  - {id: top, when: '=unit.top_floor and unit.floor_area_mm2 > 0', add: [{level: lv, openings: []}]}`;
    expect(typeIds(ok(MANSION, mansion(rules)))).toEqual(["type_1k", "type_1k__top"]);
  });
});

describe("added content reads parameters only (S38)", () => {
  it("rejects =unit.… in an added value (EVL-13)", () => {
    const rules = light("f", "=unit.corner", ", spec: {watts: =unit.floor}");
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
  });

  it("rejects building.… in a template and in an added element's when (EVL-13)", () => {
    const template = `  - {id: f, when: '=unit.corner', add: [{level: lv, equipment: [{id: 'l{building.floors_above}', type: light, mount: {kind: space, space: room}}]}]}`;
    expect(fail(MANSION, mansion(template))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
    const when = `  - {id: f, when: '=unit.corner', add: [{level: lv, equipment: [{when: '=building.kind == "mansion"', id: l, type: light, mount: {kind: space, space: room}}]}]}`;
    expect(fail(MANSION, mansion(when))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
  });

  it("rejects unit.… in a repeat range, an expression by SPEC 5.6 (EVL-13)", () => {
    const rules = `  - {id: f, when: '=unit.corner', add: [{level: lv, equipment: [{repeat: {i: "1..unit.floor"}, id: 'l{i}', type: light, mount: {kind: space, space: room}}]}]}`;
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
    // The third rule, bad, adds equipment repeated over 1..unit.floor.
    const fixture = JSON.parse(readFileSync("conformance/fixtures/evaluate/case-rules-rule_add_repeat_reads_unit.json", "utf8")) as {
      input: { entry: string; files: Record<string, string> };
    };
    const r = evaluate(fixture.input.entry, { readFile: fileReader(fixture.input.files) });
    expect(r.ok ? null : { code: r.error.code, path: r.error.path }).toEqual({ code: "EVL-13", path: ["rules", 2, "add", 0] });
  });

  it("accepts a repeat range that reads parameters", () => {
    const rules = `  - {id: f, when: '=unit.corner', add: [{level: lv, equipment: [{repeat: {i: "1..top - 8"}, id: 'l{i}', type: light, mount: {kind: space, space: room}}]}]}`;
    const lv = ((buildingsOf(ok(MANSION, mansion(rules)))[0]!.unit_types as readonly DataMap[])[1]!.levels as readonly DataMap[])[0]!;
    expect((lv.equipment as readonly DataMap[]).slice(-2).map((e) => e.id)).toEqual(["l1", "l2"]);
  });

  it("does not read text fields or ext as expressions", () => {
    const rules = light("f", "=unit.corner", ", name: '=unit.floor', ext: {note: '=unit.floor'}");
    const out = ok(MANSION, mansion(rules));
    const added = buildingsOf(out)[0]!.unit_types as readonly DataMap[];
    const lv = (added[1]!.levels as readonly DataMap[])[0]!;
    expect((lv.equipment as readonly DataMap[]).at(-1)).toMatchObject({ id: "l_f", name: "=unit.floor", ext: { note: "=unit.floor" } });
  });

  it("evaluates parameters in added content", () => {
    const rules = light("f", "=unit.corner", ", spec: {watts: =w / 91}");
    const out = ok(MANSION, mansion(rules));
    const lv = ((buildingsOf(out)[0]!.unit_types as readonly DataMap[])[1]!.levels as readonly DataMap[])[0]!;
    expect((lv.equipment as readonly DataMap[]).at(-1)!.spec).toEqual({ watts: 40n });
  });
});

describe("unknown facts (S39)", () => {
  it("rejects unit.top_floor in a detached house (EVL-15)", () => {
    const rules = `  - {id: top, when: '=unit.top_floor', add: [{level: f1, equipment: []}]}`;
    expect(fail(HOUSE, house(rules))).toEqual({ code: "EVL-15", path: ["rules", 0, "when"] });
  });

  it("accepts facts that are known in a detached house", () => {
    const rules = `  - {id: one, when: '=unit.floor == 1 and building.floors_above == 2', add: [{level: f1, equipment: []}]}`;
    const out = ok(HOUSE, house(rules));
    expect(rulesApplied(out)).toEqual({ one: ["unit_1"] });
    expect(typeIds(out)).toEqual(["type_a__one"]);
  });
});

describe("validation before rules (S40)", () => {
  // Two spaces named hall on the ground floor: an ID-01 error.
  const broken = (rules: string) => mansion(rules).replace("- {id: ev, kind: elevator", "- {id: hall, kind: elevator");

  it("rejects rules on a document that does not validate (EVL-16)", () => {
    expect(fail(MANSION, broken(light("f", "=unit.corner")))).toEqual({ code: "EVL-16", path: ["rules"] });
  });

  it("evaluates the same document when it has no rules", () => {
    const out = ok(MANSION, broken("").replace(RULES_BLOCK, ""));
    expect(validate(out).items.some((i) => i.severity === "error")).toBe(true);
  });
});

describe("new unit types (S41, S42)", () => {
  const rules = [light("z_mirror", "=unit.mirror"), light("a_second", "=unit.floor == 2")].join("\n");
  const out = ok(MANSION, mansion(rules));

  it("joins rule ids in written order and orders types by their first unit", () => {
    expect(typeIds(out)).toEqual(["type_1k", "type_1k__a_second", "type_1k__z_mirror__a_second", "type_1k__z_mirror"]);
    const types = unitTypes(out);
    expect([types.u201, types.u202, types.u203, types.u301, types.u302]).toEqual([
      "type_1k__a_second",
      "type_1k__z_mirror__a_second",
      "type_1k__a_second",
      "type_1k",
      "type_1k__z_mirror",
    ]);
  });

  it("copies the type and appends each matched rule's content in rule order", () => {
    const both = (buildingsOf(out)[0]!.unit_types as readonly DataMap[]).find((t) => t.id === "type_1k__z_mirror__a_second")!;
    const original = (buildingsOf(out)[0]!.unit_types as readonly DataMap[])[0]!;
    const ids = (t: DataMap) => ((t.levels as readonly DataMap[])[0]!.equipment as readonly DataMap[]).map((e) => e.id);
    expect(ids(both)).toEqual([...ids(original), "l_z_mirror", "l_a_second"]);
    expect({ ...both, id: null, levels: null }).toEqual({ ...original, id: null, levels: null });
  });

  it("records the units of each rule in provenance", () => {
    const evens = (f: number) => [2, 4, 6, 8, 10].map((n) => `u${f}${String(n).padStart(2, "0")}`);
    expect(rulesApplied(out)).toEqual({
      z_mirror: Array.from({ length: 9 }, (_, i) => evens(i + 2)).flat(),
      a_second: Array.from({ length: 10 }, (_, i) => `u2${String(i + 1).padStart(2, "0")}`),
    });
  });

  it("removes an original type that no unit uses any more", () => {
    const every = ok(MANSION, mansion(light("every", "=true")));
    expect(typeIds(every)).toEqual(["type_1k__every"]);
  });

  it("keeps the types and records empty lists when no unit matches", () => {
    const none = ok(MANSION, mansion(light("none", "=false")));
    expect(typeIds(none)).toEqual(["type_1k"]);
    expect(rulesApplied(none)).toEqual({ none: [] });
  });

  it("writes no rules_applied without rules", () => {
    const out = ok(MANSION, mansion("  []"));
    expect(Object.hasOwn(out.provenance as DataMap, "rules_applied")).toBe(false);
  });
});

describe("ids rules create (S85)", () => {
  const clash = JSON.parse(readFileSync(join(fixtureDir, "case-rules-rule_type_id_clash.json"), "utf8")) as {
    input: { entry: string; files: Record<string, string> };
  };
  const files = clash.input.files;
  const runClash = (text: string) =>
    evaluate(clash.input.entry, {
      readFile: (p) => (p === clash.input.entry ? encoder.encode(text) : Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined),
    });

  it("rejects a written unit type id equal to one rules create (EVL-12)", () => {
    const r = runClash(files[clash.input.entry]!);
    expect(r.ok ? null : { code: r.error.code, path: r.error.path }).toEqual({ code: "EVL-12", path: ["rules"] });
  });

  it("accepts the same written id when the rules create no such type", () => {
    const r = runClash(files[clash.input.entry]!.replaceAll("when: =unit.corner", "when: =false"));
    expect(r.ok && typeIds(r.doc).includes("type_1k__corner_outlet")).toBe(true);
  });

  // Building bldg_b writes type_1k__r201; the rule creates the same id in building bldg.
  const other = JSON.parse(readFileSync("conformance/fixtures/evaluate/case-rules-rule_type_id_clash_other_building.json", "utf8")) as {
    input: { entry: string; files: Record<string, string> };
  };
  const runOther = (text: string) =>
    evaluate(other.input.entry, { readFile: (p) => (p === other.input.entry ? encoder.encode(text) : fromDisk(`spec/examples/${p}`)) });

  it("checks a created id against the type ids of every building, the document scope (EVL-12)", () => {
    const r = runOther(other.input.files[other.input.entry]!);
    expect(r.ok ? null : { code: r.error.code, path: r.error.path }).toEqual({ code: "EVL-12", path: ["rules"] });
  });

  it("accepts the other building's id when the rule creates another one", () => {
    const r = runOther(other.input.files[other.input.entry]!.replace("id: r201", "id: r2"));
    expect(r.ok && typeIds(r.doc)).toEqual(["type_1k", "type_1k__r2", "type_1k__r201"]);
  });
});

describe("malformed rules (S89)", () => {
  it.each([
    ["an extra key in a rule", `  - {id: r, when: '=true', add: [], note: x}`, ["rules", 0]],
    ["a rule id that is not an id", `  - {id: R1, when: '=true', add: []}`, ["rules", 0]],
    ["a when that is not an expression", `  - {id: r, when: true, add: []}`, ["rules", 0, "when"]],
    ["an add that is not a list", `  - {id: r, when: '=true', add: {level: lv}}`, ["rules", 0]],
    ["an addition of spaces", `  - {id: r, when: '=true', add: [{level: lv, spaces: []}]}`, ["rules", 0, "add", 0]],
    ["an addition without level", `  - {id: r, when: '=true', add: [{equipment: []}]}`, ["rules", 0, "add", 0]],
    ["an addition whose list is not a list", `  - {id: r, when: '=true', add: [{level: lv, equipment: {id: x}}]}`, ["rules", 0, "add", 0, "equipment"]],
  ])("rejects %s (EVL-12)", (_name, rules, path) => {
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-12", path });
  });

  it("rejects rules that are not a list (EVL-12)", () => {
    expect(fail(MANSION, mansion("  r: {id: r}"))).toEqual({ code: "EVL-12", path: ["rules"] });
  });

  it("rejects a fact that does not exist (EVL-02)", () => {
    expect(fail(MANSION, mansion(light("r", "=unit.balcony")))).toEqual({ code: "EVL-02", path: ["rules", 0, "when"] });
  });

  it("rejects a condition that is not a boolean (EVL-03)", () => {
    expect(fail(MANSION, mansion(light("r", "=unit.floor")))).toEqual({ code: "EVL-03", path: ["rules", 0, "when"] });
  });
});

// The equipment the one rule of `rules` added last, in the type it creates for the mansion's corner units.
const lastAdded = (rules: string) => {
  const types = buildingsOf(ok(MANSION, mansion(rules)))[0]!.unit_types as readonly DataMap[];
  return ((types[1]!.levels as readonly DataMap[])[0]!.equipment as readonly DataMap[]).at(-1)!;
};

describe("keys in added content (rules-fixes S1-S3, S10)", () => {
  it("keeps a key outside nodes and heights as written, so it may name unit.… (S1)", () => {
    expect(lastAdded(light("f", "=unit.corner", ", spec: {'note{unit.floor}': 1}")).spec).toEqual({ "note{unit.floor}": 1n });
  });

  it("keeps such a key in mount, where validation then finds an unknown field (SCH-01, S1)", () => {
    const rules = `  - {id: f, when: '=unit.corner', add: [{level: lv, equipment: [{id: l_f, type: light, mount: {kind: space, space: room, 'n{unit.floor}': 1}}]}]}`;
    const out = ok(MANSION, mansion(rules));
    const lv = ((buildingsOf(out)[0]!.unit_types as readonly DataMap[])[1]!.levels as readonly DataMap[])[0]!;
    expect((lv.equipment as readonly DataMap[]).at(-1)!.mount).toEqual({ kind: "space", space: "room", "n{unit.floor}": 1n });
    expect(validate(out).items.filter((i) => i.severity === "error").map((i) => i.code)).toContain("SCH-01");
  });

  it.each(["nodes", "heights"])("rejects unit.… in a %s key, a template by SPEC 5.4 (EVL-13, S2)", (field) => {
    const rules = light("f", "=unit.corner", `, spec: {${field}: {'n{unit.floor}': 1}}`);
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
  });

  it("reads the keys of a cases branch under nodes, which stands for the nodes table (EVL-13, S2, S10)", () => {
    const rules = light("f", "=unit.corner", ", spec: {nodes: {cases: [{when: '=true', then: {'n{unit.floor}': 1}}, {else: {}}]}}");
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
  });

  it("reads a cases branch under a text field as text, as the walk does (S10)", () => {
    const name = lastAdded(light("f", "=unit.corner", ", name: {cases: [{when: '=true', then: '=unit.floor'}, {else: x}]}")).name;
    expect(name).toBe("=unit.floor");
  });

  it("reads the when of a cases under a text field as an expression, so unit.… there is EVL-13 (S10)", () => {
    const rules = light("f", "=unit.corner", ", name: {cases: [{when: '=unit.floor == 2', then: a}, {else: b}]}");
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
  });

  it.each(["nodes", "heights"])("reads = under a %s id named like a text field or ext as an expression (EVL-13)", (field) => {
    for (const id of ["name", "ext"]) {
      const rules = light("f", "=unit.corner", `, spec: {${field}: {${id}: '=unit.floor'}}`);
      expect(fail(MANSION, mansion(rules)), id).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
    }
    expect(lastAdded(light("f", "=unit.corner", `, spec: {${field}: {name: =w / 91, ext: =w / 91}}`)).spec).toEqual({
      [field]: { name: 40n, ext: 40n },
    });
  });

  it.each(["nodes", "heights"])("expands a %s key that reads parameters (S3)", (field) => {
    expect(lastAdded(light("f", "=unit.corner", `, spec: {${field}: {'n{top}': 1}}`)).spec).toEqual({ [field]: { n10: 1n } });
  });
});

// spec/examples/apartment.yaml after `edit`, with `rules` (YAML list items) appended. It has one building,
// bldg, whose units u201, u202, u203 (room numbers 201-203) use type_1k on building floor bf2.
type Yaml = { [k: string]: any };
const APARTMENT = "spec/examples/apartment.yaml";
const apartmentText = readFileSync(APARTMENT, "utf8");
const apartment = (edit: (d: Yaml) => void, rules: string) => {
  const d = parse(apartmentText) as Yaml;
  edit(d);
  return `${stringify(d)}rules:\n${rules}\n`;
};
const lightIn = (level: string) => (id: string, when: string) =>
  `  - {id: ${id}, when: '${when}', add: [{level: ${level}, equipment: [{id: l_${id}, type: light, mount: {kind: space, space: room}}]}]}`;
const aptLight = lightIn("lv");
// A second written type, type_1k__b, a copy of type_1k, used by u203.
const typeB = (d: Yaml) => {
  const b = d.buildings[0];
  b.unit_types.push({ ...structuredClone(b.unit_types[0]), id: "type_1k__b" });
  b.units[2].type = "type_1k__b";
};
// typeB, and b and c both hit u201 (type_1k__b__c); c alone hits u203 (type_1k__b, so type_1k__b__c too).
const typeBRules = [aptLight("b", '=unit.room_number == "201"'), aptLight("c", '=unit.room_number != "202"')].join("\n");

describe("rule ids that would clash (rules-fixes S4-S6)", () => {
  it("rejects a rule id containing __ (EVL-12, S4)", () => {
    const rules = [light("a__b", "=unit.mirror"), light("a", "=not unit.mirror"), light("b", "=not unit.mirror")].join("\n");
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-12", path: ["rules", 0] });
  });

  it.each([
    ["__", [light("a__b", "=unit.mirror")]],
    ["a repeated id", [light("r", "=unit.mirror"), light("r", "=unit.mirror").replace("l_r", "l_r2")]],
  ])("says that the restriction on %s is this implementation's, not SPEC's (S4, S5)", (_name, rules) => {
    const r = run(MANSION, mansion(rules.join("\n")));
    expect(r.ok ? "" : r.error.message).toContain("SPEC does not set");
  });

  it("rejects it before any rule applies (EVL-12, S4)", () => {
    // Applied, the first rule would fail with EVL-15 in a detached house.
    const rules = [
      `  - {id: top, when: '=unit.top_floor', add: [{level: f1, equipment: []}]}`,
      `  - {id: a__b, when: '=true', add: [{level: f1, equipment: []}]}`,
    ].join("\n");
    expect(fail(HOUSE, house(rules))).toEqual({ code: "EVL-12", path: ["rules", 1] });
  });

  it.each([
    ["two rules r", ["r", "r"], ["rules", 1]],
    ["r again after s", ["r", "s", "r"], ["rules", 2]],
  ])("rejects a repeated rule id at the later rule (EVL-12, S5): %s", (_name, ids, path) => {
    const rules = ids.map((id, i) => light(id, "=unit.mirror").replace(`l_${id}`, `l_${i}`)).join("\n");
    expect(fail(MANSION, mansion(rules))).toEqual({ code: "EVL-12", path });
  });

  // Whether `units`, each with its own original type and set of rules, got distinct type ids.
  const outcome = (r: EvalResult, units: readonly string[]) => {
    if (!r.ok) return r.error.code;
    const types = unitTypes(r.doc);
    return new Set(units.map((u) => types[u])).size === units.length ? "distinct ids" : "a shared id";
  };

  // Rule i matches the unit at index s of `units` exactly when bit i of s is set, so the units carry
  // every subset of the rules, the empty one included.
  const units = [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `2${String(n).padStart(2, "0")}`), ...[1, 2, 3, 4, 5, 6].map((n) => `30${n}`)];
  const subsets = (ids: readonly string[]) => {
    const n = 2 ** ids.length;
    const when = (i: number) =>
      units
        .slice(0, n)
        .filter((_, s) => (s >> i) & 1)
        .map((u) => `unit.room_number == "${u}"`)
        .join(" or ");
    const rules = ids.map((id, i) => light(id, `=${when(i)}`).replace(`l_${id}`, `l_${i}`)).join("\n");
    return { r: run(MANSION, mansion(rules)), n };
  };

  it("gives every subset of rules a, b, c, ab its own type id, joined as SPEC 5.11 says (S6)", () => {
    const ids = ["a", "b", "c", "ab"];
    const { r, n } = subsets(ids);
    if (!r.ok) throw new Error(`${r.error.code} at ${JSON.stringify(r.error.path)}`);
    const types = unitTypes(r.doc);
    const got = units.slice(0, n).map((u) => types[`u${u}`]);
    const subsetIds = (s: number) => ids.filter((_, i) => (s >> i) & 1);
    expect(got).toEqual(units.slice(0, n).map((_, s) => ["type_1k", ...subsetIds(s)].join("__")));
    expect(new Set(got).size).toBe(n);
  });

  it.each([
    ["a, b, a__b", ["a", "b", "a__b"]],
    ["r, r", ["r", "r"]],
  ])("never lets two subsets of %s share a type id: it rejects the rules instead (S6)", (_name, ids) => {
    const { r, n } = subsets(ids);
    expect(["distinct ids", "EVL-12"]).toContain(outcome(r, units.slice(0, n).map((u) => `u${u}`)));
  });

  it("never lets two original types with their rules share a type id: it rejects the rules instead (S6, S9)", () => {
    // u201 is (type_1k, b c), u202 (type_1k, none), u203 (type_1k__b, c).
    const r = run(APARTMENT, apartment(typeB, typeBRules));
    expect(["distinct ids", "EVL-12"]).toContain(outcome(r, ["u201", "u202", "u203"]));
  });
});

describe("created type ids (rules-fixes S9, S11)", () => {
  const clash = { code: "EVL-12", path: ["rules"] };
  const result = (r: EvalResult) => (r.ok ? typeIds(r.doc) : { code: r.error.code, path: r.error.path });

  it("rejects two original types whose rules join to one id, in one building (EVL-12, S9)", () => {
    expect(result(run(APARTMENT, apartment(typeB, typeBRules)))).toEqual(clash);
  });

  it("rejects them whichever unit comes first (EVL-12, S9)", () => {
    const swapped = (d: Yaml) => {
      typeB(d);
      d.buildings[0].units.reverse();
    };
    expect(result(run(APARTMENT, apartment(swapped, typeBRules)))).toEqual(clash);
  });

  it("rejects them across buildings, the document scope (EVL-12, S9)", () => {
    // bldg_b is a copy of bldg whose units u301-u303 use type_1k__b, without external_ids (a registry id
    // is on one element only, EXT-01); c hits u201 and u301, b only u201.
    const second = (d: Yaml) => {
      const b = structuredClone(d.buildings[0]);
      b.id = "bldg_b";
      b.floors[0].id = "bf3";
      b.unit_types = [{ ...b.unit_types[0], id: "type_1k__b" }];
      b.units = b.units.map(({ external_ids: _, ...u }: Yaml) => ({
        ...u,
        id: u.id.replace("u2", "u3"),
        room_number: u.room_number.replace("2", "3"),
        type: "type_1k__b",
        placement: { ...u.placement, floor: "bf3" },
      }));
      d.buildings.push(b);
    };
    const rules = [aptLight("b", '=unit.room_number == "201"'), aptLight("c", '=unit.room_number == "201" or unit.room_number == "301"')];
    const before = run(APARTMENT, apartment(second, aptLight("c", "=false")));
    expect(before.ok && validate(before.doc).items.filter((i) => i.severity === "error")).toEqual([]);
    expect(result(run(APARTMENT, apartment(second, rules.join("\n"))))).toEqual(clash);
  });

  it("accepts an original type id with __ when no other pair makes the same id (S9)", () => {
    // c hits u201 (type_1k__c) and u203 (type_1k__b__c); b hits no unit.
    const rules = [aptLight("b", "=false"), aptLight("c", '=unit.room_number != "202"')].join("\n");
    const r = run(APARTMENT, apartment(typeB, rules));
    expect(r.ok && unitTypes(r.doc)).toEqual({ u201: "type_1k__c", u202: "type_1k", u203: "type_1k__b__c" });
  });

  // The rule r hits u201 only and creates type_1k__r (type_a__r in the house).
  const r201 = aptLight("r", '=unit.room_number == "201"');
  it.each([
    ["a unit", (d: Yaml) => void (d.buildings[0].units[2].id = "type_1k__r")],
    ["a building", (d: Yaml) => void (d.buildings[0].id = "type_1k__r")],
    [
      "a building floor",
      (d: Yaml) => {
        d.buildings[0].floors[0].id = "type_1k__r";
        for (const u of d.buildings[0].units) u.placement.floor = "type_1k__r";
      },
    ],
  ])("rejects a created id equal to %s id, an id of the document scope (EVL-12, S11)", (_name, edit) => {
    expect(result(run(APARTMENT, apartment(edit, r201)))).toEqual(clash);
    expect(result(run(APARTMENT, apartment(edit, aptLight("r", "=false"))))).toEqual(["type_1k"]);
  });

  it.each([
    ["the site", "  id: site\n", "  id: type_a__r\n"],
    ["a parking", "  - id: parking_1\n", "  - id: type_a__r\n"],
  ])("rejects a created id equal to %s id, an id of the document scope (EVL-12, S11)", (_name, from, to) => {
    const rules = `  - {id: r, when: '=true', add: [{level: f1, equipment: []}]}`;
    expect(result(run(HOUSE, house(rules).replace(from, to)))).toEqual(clash);
    expect(result(run(HOUSE, house(rules)))).toEqual(["type_a__r"]);
  });

  it("rejects a created id equal to a roof face id, an id of the document scope (EVL-12, S11)", () => {
    const cottage = "spec/examples/cottage.yaml";
    const rules = `\nrules:\n  - {id: r, when: '=true', add: [{level: f1, equipment: []}]}\n`;
    const text = readFileSync(cottage, "utf8") + rules;
    expect(result(run(cottage, text))).toEqual(["cottage_type__r"]);
    expect(result(run(cottage, text.replace("{id: roof_1,", "{id: cottage_type__r,")))).toEqual(clash);
  });
});

describe("repeat variables named like text fields in added content (evaluate-fixes S9)", () => {
  const equipment = (repeat: string) =>
    `  - {id: f, when: '=unit.corner', add: [{level: lv, equipment: [{repeat: ${repeat}, id: 'l{label}', type: light, mount: {kind: space, space: room}}]}]}`;

  it("rejects unit.… in the values of a repeat variable named label (EVL-13)", () => {
    expect(fail(MANSION, mansion(equipment("{label: ['=unit.floor']}")))).toEqual({ code: "EVL-13", path: ["rules", 0, "add", 0] });
  });

  it("evaluates parameters in the values of a repeat variable named label", () => {
    const lv = ((buildingsOf(ok(MANSION, mansion(equipment("{label: ['=w / 91', 2]}"))))[0]!.unit_types as readonly DataMap[])[1]!
      .levels as readonly DataMap[])[0]!;
    expect((lv.equipment as readonly DataMap[]).slice(-2).map((e) => e.id)).toEqual(["l40", "l2"]);
  });
});

describe("params outside an include entry in added content (evaluator-dedupe S11)", () => {
  // Only an include entry's params holds parameter names; here params is a field, so its name and label
  // are text and its ext is not read. The walk rejects params below the top with EVL-12 when the rule holds.
  it.each([
    ["an equipment's params", ", params: {name: '=unit.floor'}", ["params"]],
    ["params inside spec", ", spec: {params: {label: '=unit.floor'}}", ["spec", "params"]],
    ["ext inside params", ", params: {ext: {note: '=unit.floor'}}", ["params"]],
  ])("reads %s as a field: EVL-12 there when the rule holds, nothing when it holds for no unit", (_name, extra, at) => {
    expect(fail(MANSION, mansion(light("f", "=unit.corner", extra)))).toEqual({
      code: "EVL-12",
      path: ["rules", 0, "add", 0, "equipment", 0, ...at],
    });
    expect(rulesApplied(ok(MANSION, mansion(light("f", "=unit.floor > 100", extra))))).toEqual({ f: [] });
  });
});
