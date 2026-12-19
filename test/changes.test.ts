import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import changesAdapter from "../scripts/adapters/changes.ts";
import { compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { applyChangeList } from "../src/core/changes/apply.ts";
import { parseSource, sourceToData } from "../src/core/evaluate/load.ts";
import { applyChanges, type Data, type DataMap, type EvalResult, evaluate, validate } from "../src/core/index.ts";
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

  it.each(["../x.yaml", "../../x.yaml", "../../../x.yaml", "./../y/.././x.yaml", "y//x.yaml", "/../x.yaml", "../..", "../x.yaml/"])(
    "names the file an import of %j from the same file names",
    (rel) => {
      const ENTRY = "p/q/doc.yaml";
      const readPaths = (text: string, apply: typeof evaluate) => {
        const seen: string[] = [];
        apply(ENTRY, {
          readFile: (p) => {
            seen.push(p);
            return p === ENTRY ? encoder.encode(text) : undefined;
          },
        });
        return seen;
      };
      const hash = "0".repeat(64);
      const imported = readPaths(`madori: "1.0"\nimports:\n  lx: {path: "${rel}", sha256: "${hash}"}\nbuildings: []\n`, evaluate);
      const base = readPaths(`madori_changes: "1.0"\nbase: {path: "${rel}", sha256: "${hash}"}\nchanges: []\n`, applyChanges);
      expect(imported).toHaveLength(2);
      expect(base).toEqual(imported);
    },
  );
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

describe("targets are never looked up inside ext or provenance (changes-ext, SPEC 7, 11, 4.10)", () => {
  const fixtureFiles = (id: string): Record<string, string> =>
    (JSON.parse(readFileSync(join("conformance/fixtures", `${id}.json`), "utf8")) as { input: { files: Record<string, string> } }).input
      .files;
  const fromFiles = (files: Record<string, string>): EvalResult =>
    applyChanges("case.changes.yaml", { readFile: (p) => (Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined) });
  const fromFixture = (id: string) => fromFiles(fixtureFiles(id));
  const baseOf = (id: string, file: string) => fixtureFiles(id)[file]!;

  const EXT_BASE = baseOf("changes/case-changes-remove_target_in_ext", "ext_base.yaml");
  const SCOPES_BASE = baseOf("changes/case-changes-scope_lists_in_ext", "ext_scopes_base.yaml");
  const PROVENANCE_BASE = baseOf("changes/case-changes-remove_target_in_provenance", "provenance_base.yaml");

  const onBase = (base: string, changes: string): EvalResult =>
    fromFiles({
      "case.changes.yaml": `madori_changes: "1.0"\nbase: {path: b.yaml, sha256: "${sha256(base)}"}\nchanges:\n${changes}`,
      "b.yaml": base,
    });
  const swap = (base: string, from: string, to: string) => {
    expect(base).toContain(from);
    return base.replace(from, to);
  };
  const errorOf = (r: EvalResult) => (r.ok ? "applied" : { code: r.error.code, path: [...r.error.path], message: r.error.message });
  const docOf = (r: EvalResult): DataMap => {
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.doc;
  };
  const notFound = (address: string) => ({
    code: "CHG-01",
    path: ["changes", 0],
    message: expect.stringContaining(`"${address}" does not exist`),
  });
  const parsed = (text: string) => sourceToData(parseSource(encoder.encode(text), []), []) as DataMap;
  const room = (doc: DataMap) => byId(get(level(doc), "spaces"), "room");
  const SET_ROOM = "  - {op: set, target: type_1k/room, path: floor_finish, value: tatami}";
  const SET_U101 = '  - {op: set, target: u101, path: room_number, value: "101A"}';

  it("rejects remove, replace, and set of an id that exists only inside ext, and changes nothing (S1)", () => {
    for (const id of [
      "changes/case-changes-remove_target_in_ext",
      "changes/case-changes-replace_target_in_ext",
      "changes/case-changes-set_target_in_ext",
    ]) {
      expect(errorOf(fromFixture(id)), id).toEqual(notFound("ghost"));
    }
    for (const change of [
      "{op: remove, target: type_1k/ghost_s}",
      "{op: replace, target: type_1k/ghost_s, value: {id: ghost_s}}",
      "{op: set, target: type_1k/ghost_s, path: note, value: y}",
    ]) {
      expect(errorOf(onBase(EXT_BASE, `  - ${change}`)), change).toEqual(notFound("type_1k/ghost_s"));
    }
    expect(errorOf(fromFixture("changes/case-changes-remove_scoped_target_in_ext"))).toEqual(notFound("type_1k/ghost_s"));

    const base = parsed(EXT_BASE);
    for (const change of [
      { op: "remove", target: "ghost" },
      { op: "replace", target: "ghost", value: { id: "ghost", note: "y" } },
      { op: "set", target: "ghost", path: "note", value: "y" },
      { op: "set", target: "type_1k/ghost_s", path: "note", value: "y" },
    ]) {
      expect(() => applyChangeList(base, [change], "0".repeat(64), schemaIssues)).toThrow(
        expect.objectContaining({ code: "CHG-01" }),
      );
    }
    expect(base).toEqual(parsed(EXT_BASE));
    expect(get(base, "buildings", 0, "ext")).toEqual({ "com.acme": { id: "ghost", note: "x" }, "org.example": { id: "u101" } });
  });

  it("finds an element whose id also sits in ext tables, scoped at two depths and in the document scope (S2)", () => {
    const doc = docOf(fromFixture("changes/case-changes-target_id_also_in_ext"));
    expect(room(doc)).toMatchObject({ id: "room", floor_finish: "tatami", ext: { "com.acme": { id: "room" } } });
    expect(get(level(doc), "ext")).toEqual({ "com.acme": { rooms: [{ id: "room", note: "deep" }], probe: { id: "ghost_s" } } });

    const ownExtOnly = swap(EXT_BASE, "rooms: [{id: room, note: deep}], ", "");
    const levelExtOnly = swap(EXT_BASE, ", ext: {com.acme: {id: room}}}", "}");
    for (const base of [ownExtOnly, levelExtOnly]) {
      const replace = "  - {op: replace, target: type_1k/room, value: {id: room, kind: japanese, boundary: [a, b, c, d]}}";
      expect(room(docOf(onBase(base, replace)))).toEqual({ id: "room", kind: "japanese", boundary: ["a", "b", "c", "d"] });
      expect(get(room(docOf(onBase(base, SET_ROOM))), "floor_finish")).toBe("tatami");
    }

    const unit = docOf(fromFixture("changes/case-changes-document_target_id_also_in_ext"));
    expect(get(unit, "buildings", 0, "units", 0, "room_number")).toBe("101A");
    expect(get(unit, "buildings", 0, "ext", "org.example")).toEqual({ id: "u101" });
    const deeper = swap(EXT_BASE, "org.example: {id: u101}", "org.example: {list: [{deeper: {id: u101}}]}");
    expect(get(docOf(onBase(deeper, SET_U101)), "buildings", 0, "units", 0, "room_number")).toBe("101A");
  });

  it("rejects an add whose parent exists only inside ext (S3)", () => {
    expect(errorOf(fromFixture("changes/case-changes-add_parent_in_ext"))).toEqual(notFound("ghost"));
    expect(errorOf(onBase(EXT_BASE, "  - {op: add, parent: type_1k/ghost_s, collection: items, value: {id: z}}"))).toEqual(
      notFound("type_1k/ghost_s"),
    );
    const add =
      "  - {op: add, parent: type_1k/lv, collection: equipment, value: {id: light1, type: light, mount: {kind: ceiling, space: room, at: [1820, 1820]}, spec: {kind: ceiling_socket}}}";
    expect(ids(get(level(docOf(onBase(EXT_BASE, add))), "equipment"))).toEqual(["light1"]);
  });

  it("skips the ext of a table without an id too, such as listing (S1)", () => {
    const base = `${EXT_BASE}listing: {ext: {com.acme: {id: lghost, note: x}}}\n`;
    expect(errorOf(onBase(base, "  - {op: set, target: lghost, path: note, value: y}"))).toEqual(notFound("lghost"));
  });

  it("sets the found element's whole ext through path ext; a path cannot name a domain-form ext key (S4)", () => {
    const doc = docOf(onBase(EXT_BASE, "  - {op: set, target: type_1k/room, path: ext, value: {com.acme: {id: room, x: 1}}}"));
    expect(get(room(doc), "ext")).toEqual({ "com.acme": { id: "room", x: 1n } });
    const replaced = docOf(onBase(EXT_BASE, "  - {op: set, target: type_1k/room, path: ext, value: {org.example: {x: 1}}}"));
    expect(get(room(replaced), "ext")).toEqual({ "org.example": { x: 1n } });
    const dotted = onBase(EXT_BASE, "  - {op: set, target: type_1k/room, path: ext.com.acme.x, value: 1}");
    expect(errorOf(dotted)).toMatchObject({ code: "CHG-04", path: [], message: expect.stringContaining("SCH-01") });
  });

  it("rejects a target or parent that exists only under provenance, and finds an element also named there (S7)", () => {
    expect(errorOf(fromFixture("changes/case-changes-remove_target_in_provenance"))).toEqual(notFound("pghost"));
    expect(errorOf(onBase(PROVENANCE_BASE, "  - {op: add, parent: pghost, collection: items, value: {id: z}}"))).toEqual(
      notFound("pghost"),
    );
    const params = {
      p: [{ id: "u101" }, { id: "pghost" }],
      q: { unit_types: [{ id: "type_1k", levels: [{ id: "lv", spaces: [{ id: "room" }] }] }] },
    };
    expect(get(parsed(PROVENANCE_BASE), "provenance", "params")).toEqual(params);

    const unit = docOf(fromFixture("changes/case-changes-target_id_also_in_provenance"));
    expect(get(unit, "buildings", 0, "units", 0, "room_number")).toBe("101A");
    expect(get(unit, "provenance", "params")).toEqual(params);
    const scoped = docOf(fromFixture("changes/case-changes-scope_lists_in_provenance"));
    expect(get(room(scoped), "floor_finish")).toBe("tatami");
    expect(get(scoped, "provenance", "params")).toEqual(params);
  });

  it("reads scope/id as an element inside the scope, never the scope element itself (S8)", () => {
    expect(errorOf(fromFixture("changes/case-changes-scope_address_names_scope_unit_type"))).toEqual(notFound("type_1k/type_1k"));
    expect(errorOf(fromFixture("changes/case-changes-scope_address_names_scope_floor"))).toEqual(notFound("bf2/bf2"));

    const inUnitType = docOf(fromFixture("changes/case-changes-scope_address_inner_unit_type"));
    const unitType = get(inUnitType, "buildings", 0, "unit_types", 0);
    expect(get(unitType, "status")).toBeUndefined();
    expect(get(unitType, "equipment")).toEqual([
      { id: "type_1k", type: "ventilation_24h", mount: { kind: "unit" }, status: "optional" },
    ]);

    const inFloor = docOf(fromFixture("changes/case-changes-scope_address_inner_floor"));
    const floor = get(inFloor, "buildings", 0, "floors", 0);
    expect(get(floor, "name")).toBeUndefined();
    expect(get(byId(get(floor, "spaces"), "bf1"), "name")).toBe("Z");
  });

  it("finds a circuit inside an equipment's spec (S9)", () => {
    const doc = ok("  - {op: set, target: type_1k/c1, path: ampere, value: 20}");
    expect(get(equipment(doc, "board"), "spec", "circuits", 0)).toMatchObject({ id: "c1", ampere: 20n });
  });

  it("makes no scope and no hit of unit_types or floors inside ext (S10)", () => {
    expect(get(room(docOf(fromFixture("changes/case-changes-scope_lists_in_ext"))), "floor_finish")).toBe("tatami");
    expect(errorOf(fromFixture("changes/case-changes-remove_scope_element_in_ext"))).toEqual(notFound("ghost_t"));
    const floors = swap(SCOPES_BASE, "{com.acme: {unit_types:", "{com.acme: {floors:");
    expect(get(room(docOf(onBase(floors, SET_ROOM))), "floor_finish")).toBe("tatami");
    expect(errorOf(onBase(floors, "  - {op: remove, target: ghost_t}"))).toEqual(notFound("ghost_t"));
  });
});
