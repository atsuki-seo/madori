import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import changesAdapter from "../scripts/adapters/changes.ts";
import { compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { applyChangeList } from "../src/core/changes/apply.ts";
import { parseSource, sourceToData } from "../src/core/evaluate/load.ts";
import { applyChanges, type Data, type DataMap, type EvalResult, validate } from "../src/core/index.ts";
import { schemaIssues } from "../src/core/validate/schema.ts";

const encoder = new TextEncoder();
const BASE = readFileSync("spec/examples/apartment.yaml", "utf8");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function run(changes: string, opts: { sha?: string; files?: Record<string, string>; entry?: string } = {}): EvalResult {
  const doc = `madori_changes: "1.0"\nbase: {path: apartment.yaml, sha256: "${opts.sha ?? sha256(BASE)}"}\nchanges:\n${changes}`;
  const files: Record<string, string> = opts.files ?? { "case.changes.yaml": doc, "apartment.yaml": BASE };
  return applyChanges(opts.entry ?? "case.changes.yaml", {
    readFile: (p) => (Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined),
  });
}

function ok(changes: string): DataMap {
  const r = run(changes);
  if (!r.ok) throw new Error(`${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return r.doc;
}

function fail(changes: string, opts: Parameters<typeof run>[1] = {}): { code: string; path: (string | number)[] } {
  const r = run(changes, opts);
  if (r.ok) throw new Error("expected an error, got a document");
  return { code: r.error.code, path: [...r.error.path] };
}

function get(d: Data | undefined, ...path: (string | number)[]): Data | undefined {
  let cur = d;
  for (const k of path) {
    if (Array.isArray(cur) && typeof k === "number") cur = cur[k];
    else if (cur !== null && typeof cur === "object" && !Array.isArray(cur) && typeof k === "string") cur = (cur as DataMap)[k];
    else return undefined;
  }
  return cur;
}

function byId(list: Data | undefined, id: string): Data | undefined {
  return (list as readonly Data[]).find((x) => get(x, "id") === id);
}

const level = (doc: DataMap, i = 0) => get(doc, "buildings", 0, "unit_types", 0, "levels", i);
const equipment = (doc: DataMap, id: string) => byId(get(level(doc), "equipment"), id);
const ids = (list: Data | undefined) => (list as readonly Data[]).map((x) => get(x, "id"));

function baseData(): DataMap {
  return sourceToData(parseSource(encoder.encode(BASE), []), []) as DataMap;
}

describe("change fixtures (S46-S48, S99, S100)", () => {
  const diverged = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));
  const files = readdirSync("conformance/fixtures/changes")
    .filter((f) => f.endsWith(".json"))
    .sort();
  const load = (file: string) =>
    parseFixture(`changes/${file}`, readFileSync(join("conformance/fixtures/changes", file), "utf8"));

  it("exist", () => expect(files.length).toBeGreaterThan(0));

  it.each(files)("%s", (file) => {
    const fixture = load(file);
    const verdict = compareResult(fixture, changesAdapter(fixture.input));
    if (diverged.has(`changes/${file}`)) expect(verdict.match).toBe(false);
    else expect(verdict.match ? "match" : verdict.reason).toBe("match");
  });
});

describe("set (S99)", () => {
  it("follows a dotted path through tables and array indices", () => {
    const doc = ok("  - {op: set, target: type_1k/board, path: spec.circuits.0.voltage, value: 200}");
    const circuits = get(equipment(doc, "board"), "spec", "circuits");
    expect(get(circuits, 0)).toMatchObject({ id: "c1", voltage: 200n });
    expect(get(circuits, 1)).toMatchObject({ id: "c2", voltage: 100n });
    expect(get(equipment(doc, "board"), "spec.circuits.0.voltage")).toBeUndefined();
  });

  it("creates tables the path passes through", () => {
    const doc = ok("  - {op: set, target: type_1k/kitchen, path: ceiling.height_mm, value: 2300}");
    expect(get(byId(get(level(doc), "spaces"), "kitchen"), "ceiling")).toEqual({ height_mm: 2300n });
  });

  it("sets an element of the document scope addressed by its id alone", () => {
    const doc = ok('  - {op: set, target: u201, path: room_number, value: "201A"}');
    expect(get(byId(get(doc, "buildings", 0, "units"), "u201"), "room_number")).toBe("201A");
  });

  it("rejects an index outside the array, a key into an array, and a key into a value (CHG-01)", () => {
    expect(fail("  - {op: set, target: type_1k/board, path: spec.circuits.9.voltage, value: 200}")).toEqual({
      code: "CHG-01",
      path: ["changes", 0],
    });
    expect(fail("  - {op: set, target: type_1k/board, path: spec.circuits.first.voltage, value: 200}").code).toBe("CHG-01");
    expect(fail("  - {op: set, target: type_1k/board, path: spec.circuits.-1.voltage, value: 200}").code).toBe("CHG-01");
    expect(fail("  - {op: set, target: type_1k/room, path: name.first, value: x}").code).toBe("CHG-01");
  });
});

describe("add (S100)", () => {
  it("creates the array when the parent has none", () => {
    expect(get(level(baseData(), 1), "equipment")).toBeUndefined();
    const doc = ok(
      "  - {op: add, parent: type_1k/lv_loft, collection: equipment, value: {id: loft_light, type: light, mount: {kind: ceiling, space: loft, at: [1820, 5000]}, spec: {kind: ceiling_socket}}}",
    );
    expect(ids(get(level(doc, 1), "equipment"))).toEqual(["loft_light"]);
  });

  it("appends to the end of an existing array", () => {
    const doc = ok(
      "  - {op: add, parent: type_1k/lv, collection: equipment, value: {id: alarm_k2, type: fire_alarm, circuit: c1, mount: {kind: ceiling, space: kitchen, at: [2730, 5200]}, spec: {sensor: heat}}}",
    );
    expect(ids(get(level(doc), "equipment")).at(-1)).toBe("alarm_k2");
  });

  it("rejects a collection that is not an array (CHG-01)", () => {
    expect(fail("  - {op: add, parent: type_1k/lv, collection: name, value: {id: x}}")).toEqual({
      code: "CHG-01",
      path: ["changes", 0],
    });
  });
});

describe("remove and replace", () => {
  it("removes the element from its array", () => {
    const doc = ok("  - {op: remove, target: type_1k/alarm_w}");
    const before = ids(get(level(baseData()), "equipment"));
    expect(ids(get(level(doc), "equipment"))).toEqual(before.filter((id) => id !== "alarm_w"));
  });

  it("replaces the element in place, keeping its id", () => {
    const doc = ok(
      "  - {op: replace, target: type_1k/light_w, value: {id: light_w, type: light, circuit: c1, mount: {kind: ceiling, space: room, at: [1820, 1820]}, spec: {kind: ceiling_light}}}",
    );
    const all = ids(get(level(doc), "equipment"));
    expect(all.indexOf("light_w")).toBe(ids(get(level(baseData()), "equipment")).indexOf("light_w"));
    expect(get(equipment(doc, "light_w"), "spec")).toEqual({ kind: "ceiling_light" });
  });

  it("rejects a replacement with another id or without one (CHG-03)", () => {
    expect(fail("  - {op: replace, target: type_1k/tv1, value: {id: tv9, type: tv_outlet, mount: {kind: unit}}}")).toEqual({
      code: "CHG-03",
      path: ["changes", 0],
    });
    expect(fail("  - {op: replace, target: type_1k/tv1, value: [tv1]}").code).toBe("CHG-03");
  });
});

describe("targets (CHG-01)", () => {
  it("finds an element of a unit type or building floor only through its scope", () => {
    expect(fail("  - {op: remove, target: room}")).toEqual({ code: "CHG-01", path: ["changes", 0] });
    expect(fail("  - {op: remove, target: corridor2}").code).toBe("CHG-01");
    const doc = ok('  - {op: set, target: bf2/corridor2, path: name, value: "corridor"}');
    expect(get(byId(get(doc, "buildings", 0, "floors", 0, "spaces"), "corridor2"), "name")).toBe("corridor");
  });

  it("rejects a scope that does not exist", () => {
    expect(fail("  - {op: remove, target: nope/room}")).toEqual({ code: "CHG-01", path: ["changes", 0] });
  });

  it("rejects a target that is not unique", () => {
    const r = fail(
      [
        "  - {op: add, parent: type_1k/lv, collection: equipment, value: {id: tv1, type: tv_outlet, mount: {kind: unit}}}",
        "  - {op: remove, target: type_1k/tv1}",
      ].join("\n"),
    );
    expect(r).toEqual({ code: "CHG-01", path: ["changes", 1] });
  });

  it("rejects an unknown op and a change without its fields", () => {
    expect(fail("  - {op: move, target: type_1k/tv1}")).toEqual({ code: "CHG-01", path: ["changes", 0] });
    expect(fail("  - {op: set, target: type_1k/tv1, value: 1}").code).toBe("CHG-01");
    expect(fail("  - {op: add, parent: type_1k/lv, value: {id: x}}").code).toBe("CHG-01");
  });

  it("rejects a change document without madori_changes", () => {
    const files = { "case.changes.yaml": "base: {path: apartment.yaml, sha256: x}\nchanges: []\n", "apartment.yaml": BASE };
    expect(fail("", { files })).toEqual({ code: "CHG-01", path: [] });
  });
});

describe("order (S46)", () => {
  it("applies changes in the order written, each seeing the earlier ones", () => {
    const doc = ok(
      [
        "  - {op: remove, target: type_1k/out_w2}",
        "  - {op: add, parent: type_1k/lv, collection: equipment, value: {id: out_w2, type: outlet, mount: {kind: wall, edge: e_bc, face: room, offset_mm: 1500, height_mm: 250}, spec: {gangs: 2, grounding: e, voltage: 100}}}",
        "  - {op: set, target: type_1k/out_w2, path: mount.offset_mm, value: 1600}",
      ].join("\n"),
    );
    expect(get(equipment(doc, "out_w2"), "mount")).toMatchObject({ edge: "e_bc", offset_mm: 1600n });
    expect(ids(get(level(doc), "equipment")).at(-1)).toBe("out_w2");
  });

  it("fails on a change whose target an earlier change removed", () => {
    expect(fail("  - {op: remove, target: type_1k/tv1}\n  - {op: set, target: type_1k/tv1, path: x, value: 1}")).toEqual({
      code: "CHG-01",
      path: ["changes", 1],
    });
  });
});

describe("the base (CHG-02)", () => {
  it("rejects a base whose SHA-256 differs", () => {
    expect(fail("  []", { sha: "0".repeat(64) })).toEqual({ code: "CHG-02", path: ["base"] });
  });

  it("rejects a base that cannot be read", () => {
    const doc = `madori_changes: "1.0"\nbase: {path: missing.yaml, sha256: "${sha256(BASE)}"}\nchanges: []\n`;
    expect(fail("", { files: { "case.changes.yaml": doc } })).toEqual({ code: "CHG-02", path: ["base"] });
  });

  it("reads the base relative to the change document", () => {
    const doc = `madori_changes: "1.0"\nbase: {path: ../apartment.yaml, sha256: "${sha256(BASE)}"}\nchanges: []\n`;
    const r = run("", { entry: "build/case.changes.yaml", files: { "build/case.changes.yaml": doc, "apartment.yaml": BASE } });
    expect(r.ok).toBe(true);
  });
});

describe("the base document", () => {
  const changeDoc = (base: string) => `madori_changes: "1.0"\n${base}changes: []\n`;

  it("rejects a change document without base, or with a base that is not a table (CHG-02)", () => {
    for (const base of ["", "base: apartment.yaml\n", `base: {path: apartment.yaml}\n`]) {
      const files = { "case.changes.yaml": changeDoc(base), "apartment.yaml": BASE };
      expect(fail("", { files })).toEqual({ code: "CHG-02", path: ["base"] });
    }
  });

  it("rejects a base file that is not a mapping (CHG-04)", () => {
    const list = "- id: a\n- id: b\n";
    const files = { "case.changes.yaml": changeDoc(`base: {path: list.yaml, sha256: "${sha256(list)}"}\n`), "list.yaml": list };
    expect(fail("", { files })).toEqual({ code: "CHG-04", path: ["base"] });
  });
});

describe("the result validates (CHG-04)", () => {
  it("rejects a result that breaks the schema", () => {
    expect(fail("  - {op: set, target: type_1k/room, path: kind, value: 5}")).toEqual({ code: "CHG-04", path: [] });
  });

  // house.yaml has EDG-02 warnings and no errors.
  const HOUSE = readFileSync("spec/examples/house.yaml", "utf8");
  const onHouse = (changes: string): EvalResult => {
    const doc = `madori_changes: "1.0"\nbase: {path: house.yaml, sha256: "${sha256(HOUSE)}"}\nchanges:\n${changes}`;
    const files: Record<string, string> = { "case.changes.yaml": doc, "house.yaml": HOUSE };
    return applyChanges("case.changes.yaml", {
      readFile: (p) => (Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined),
    });
  };

  it("applies changes to a base whose result has warnings but no errors", () => {
    const items = validate(sourceToData(parseSource(encoder.encode(HOUSE), []), []) as DataMap).items;
    expect(items.filter((i) => i.severity === "error")).toEqual([]);
    expect(items.map((i) => i.code)).toContain("EDG-02");

    const r = onHouse("  - {op: set, target: site, path: registered_area_m2, value: 90}");
    expect(r.ok ? get(r.doc, "site", "registered_area_m2") : r.error.code).toBe(90n);
  });

  it("removes an element held by a mapping key, together with its key", () => {
    const r = onHouse("  - {op: remove, target: site}");
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    expect(Object.hasOwn(r.doc, "site")).toBe(false);
    expect(Object.keys(r.doc)).toContain("buildings");
  });
});

describe("a failure applies nothing (S47)", () => {
  const first = { op: "set", target: "type_1k/room", path: "floor_finish", value: "tatami" };
  const failing: [string, Data][] = [
    ["CHG-01", { op: "remove", target: "type_1k/nothing" }],
    ["CHG-03", { op: "replace", target: "type_1k/tv1", value: { id: "tv9", type: "tv_outlet", mount: { kind: "unit" } } }],
    ["CHG-04", { op: "set", target: "type_1k/room", path: "kind", value: 5n }],
  ];

  it.each(failing)("%s leaves the base as it was", (code, change) => {
    const base = baseData();
    expect(() => applyChangeList(base, [first, change], "0".repeat(64), schemaIssues)).toThrow(
      expect.objectContaining({ code }),
    );
    expect(base).toEqual(baseData());
  });

  it("returns no document", () => {
    const r = run("  - {op: set, target: type_1k/room, path: floor_finish, value: tatami}\n  - {op: remove, target: type_1k/nothing}");
    expect(r).toEqual({ ok: false, error: expect.objectContaining({ code: "CHG-01" }) });
  });
});

describe("provenance (S48)", () => {
  it("records the change document's SHA-256", () => {
    const changes = "  - {op: set, target: type_1k/room, path: floor_finish, value: tatami}";
    const text = `madori_changes: "1.0"\nbase: {path: apartment.yaml, sha256: "${sha256(BASE)}"}\nchanges:\n${changes}`;
    expect(get(ok(changes), "provenance", "changes")).toEqual([sha256(text)]);
  });

  it("appends to the hashes already recorded, in order", () => {
    const base = { ...baseData(), provenance: { evaluator: { name: "x", version: "1" }, changes: ["a".repeat(64)] } };
    const out = applyChangeList(base, [], "b".repeat(64), schemaIssues);
    expect(get(out, "provenance")).toEqual({ evaluator: { name: "x", version: "1" }, changes: ["a".repeat(64), "b".repeat(64)] });
  });
});
