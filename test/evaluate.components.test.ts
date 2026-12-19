import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import evaluateAdapter, { fromData } from "../scripts/adapters/evaluate.ts";
import renameAdapter from "../scripts/adapters/rename.ts";
import transformAdapter from "../scripts/adapters/transform.ts";
import {
  type Adapter,
  compareResult,
  differences,
  parseDivergences,
  parseFixture,
  type Value,
  type ValueObject,
} from "../scripts/lib/fixtures.ts";
import { type Data, evaluate, type EvalResult } from "../src/core/index.ts";
import { transformVector } from "../src/core/geom/transform.ts";
import { Rational } from "../src/core/num/rational.ts";

const encoder = new TextEncoder();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function run(files: Record<string, string>, entry = "doc.yaml"): EvalResult {
  return evaluate(entry, { readFile: (p) => (Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined) });
}

type Plain = null | boolean | string | bigint | Plain[] | { [key: string]: Plain };

function plain(d: Data): Plain {
  if (d instanceof Rational) return `${d.num}/${d.den}`;
  if (Array.isArray(d)) return d.map(plain);
  if (d !== null && typeof d === "object") return Object.fromEntries(Object.entries(d).map(([k, x]) => [k, plain(x as Data)]));
  return d as Plain;
}

type Doc = { [key: string]: Plain };

function ok(files: Record<string, string>, entry?: string): Doc {
  const r = run(files, entry);
  if (!r.ok) throw new Error(`${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return plain(r.doc) as Doc;
}

function fail(files: Record<string, string>): { code: string; path: (string | number)[] } {
  const r = run(files);
  if (r.ok) throw new Error("expected an error");
  return { code: r.error.code, path: [...r.error.path] };
}

const LEVEL = ["buildings", 0, "unit_types", 0, "levels", 0] as const;
const INCLUDE = [...LEVEL, "include", 0];

// A document with `components` (or other top-level text) and one level whose body is `level`.
function src(top: string, level: string): string {
  return `madori: "1.0"\n${top}\nbuildings:\n  - id: b\n    unit_types:\n      - id: t\n        levels:\n          - id: lv\n${level
    .split("\n")
    .map((l) => `            ${l}`)
    .join("\n")}\n`;
}

function level(doc: Doc): Doc {
  return ((doc.buildings as Doc[])[0]!.unit_types as Doc[])[0]!.levels![0 as never] as Doc;
}

function levelOf(top: string, body: string, extra: Record<string, string> = {}): Doc {
  return level(ok({ "doc.yaml": src(top, body), ...extra }));
}

describe("component parameters, existence, and cycles (S30)", () => {
  const C = "components:\n  c: {params: {a: {}, b: {default: 2}}, nodes: {p: ['=a', '=b']}}";

  it("passes given parameters and fills defaults", () => {
    expect(levelOf(C, "include: [{component: c, as: k, params: {a: 1}}]").nodes).toEqual({ k_p: [1n, 2n] });
  });

  it("a missing required parameter is EVL-08", () => {
    expect(fail({ "doc.yaml": src(C, "include: [{component: c, as: k}]") })).toEqual({
      code: "EVL-08",
      path: [...INCLUDE, "params"],
    });
  });

  it("an undeclared parameter is EVL-08", () => {
    expect(fail({ "doc.yaml": src(C, "include: [{component: c, as: k, params: {a: 1, z: 1}}]") })).toEqual({
      code: "EVL-08",
      path: [...INCLUDE, "params", "z"],
    });
  });

  it("a component that does not exist is EVL-08", () => {
    expect(fail({ "doc.yaml": src(C, "include: [{component: nope, as: k}]") })).toEqual({ code: "EVL-08", path: INCLUDE });
  });

  it("a component that includes itself through another is EVL-08", () => {
    const top = "components:\n  a: {include: [{component: b, as: x}]}\n  b: {include: [{component: a, as: y}]}";
    expect(fail({ "doc.yaml": src(top, "include: [{component: a, as: k}]") })).toEqual({
      code: "EVL-08",
      path: ["components", "b", "include", 0],
    });
  });

  it("the same component included twice side by side is not a cycle", () => {
    const top = "components:\n  a: {nodes: {p: [0, 0]}}\n  b: {include: [{component: a, as: x}, {component: a, as: y}]}";
    expect(levelOf(top, "include: [{component: b, as: k}]").nodes).toEqual({ k_x_p: [0n, 0n], k_y_p: [0n, 0n] });
  });

  it("a default sees the parameters declared before it and the document parameters", () => {
    const top = "params: {w: 10}\ncomponents:\n  c: {params: {a: {}, b: {default: '=a + w'}}, nodes: {p: ['=b', 0]}}";
    expect(levelOf(top, "include: [{component: c, as: k, params: {a: 1}}]").nodes).toEqual({ k_p: [11n, 0n] });
  });
});

describe("id prefixes and references (S31)", () => {
  const top = `components:
  c:
    nodes: {a: [0, 0], b: [1000, 0]}
    edges: [{id: w, from: a, to: b, kind: wall, wall: {thickness_mm: 100}}]
    spaces: [{id: s, kind: k, boundary: [a, b]}]
    openings:
      - {id: d, edge: w, kind: door, door: {into: kitchen}}
      - {id: d2, edge: w, kind: door, door: {into: s}}
    equipment:
      - {id: pb, type: panel_board, mount: {kind: space, space: s}, spec: {circuits: [{id: c1}]}}
      - {id: sw, type: switch, circuit: c1, mount: {kind: wall, edge: w, face: kitchen}, controls: [la, other], group: g}`;

  it("prefixes ids defined inside and rewrites only references to them", () => {
    const out = levelOf(top, "nodes: {p: [0, 0]}\ninclude: [{component: c, as: x}]");
    expect(out.nodes).toEqual({ p: [0n, 0n], x_a: [0n, 0n], x_b: [1000n, 0n] });
    expect(out.edges).toEqual([{ id: "x_w", from: "x_a", to: "x_b", kind: "wall", wall: { thickness_mm: 100n } }]);
    expect(out.spaces).toEqual([{ id: "x_s", kind: "k", boundary: ["x_a", "x_b"] }]);
    expect(out.openings).toEqual([
      { id: "x_d", edge: "x_w", kind: "door", door: { into: "kitchen" } },
      { id: "x_d2", edge: "x_w", kind: "door", door: { into: "x_s" } },
    ]);
    expect(out.equipment).toEqual([
      { id: "x_pb", type: "panel_board", mount: { kind: "space", space: "x_s" }, spec: { circuits: [{ id: "x_c1" }] } },
      {
        id: "x_sw",
        type: "switch",
        circuit: "x_c1",
        mount: { kind: "wall", edge: "x_w", face: "kitchen" },
        controls: ["la", "other"],
        group: "x_g",
      },
    ]);
  });

  it("the mansion example's wet core keeps core_d and its door into the including kitchen", () => {
    const id = "evaluate/example-mansion.src.json";
    const fixture = parseFixture(id, readFileSync(join("conformance/fixtures", id), "utf8"));
    const input = fixture.input as { files: Record<string, string> };
    const text = input.files["mansion.src.yaml"]!;
    // Rules apply after expansion (SPEC 6.2) and leave this layout type as expanded.
    const files = { ...input.files, "mansion.src.yaml": text.slice(0, text.indexOf("\nrules:")) + text.slice(text.indexOf("\nlisting:")) };
    const out = ok(files, "mansion.src.yaml");
    const type = ((out.buildings as Doc[])[0]!.unit_types as Doc[])[0]!;
    const lv = (type.levels as Doc[])[0]!;
    expect(lv.nodes).toHaveProperty("core_d");
    expect((lv.openings as Doc[]).find((o) => o.id === "core_door_wc")).toMatchObject({ edge: "core_w_im", door: { into: "kitchen" } });
    const r = run(files, "mansion.src.yaml");
    if (!r.ok) throw r.error;
    const actual = fromData(r.doc) as ValueObject;
    const expected = (fixture.expect as { ok: ValueObject }).ok;
    const first = (d: ValueObject) => ((d.buildings as ValueObject[])[0]!.unit_types as Value[])[0]!;
    expect(differences(first(expected), first(actual))).toEqual([]);
  });
});

describe("coordinate transforms (S32)", () => {
  const top = `components:
  c:
    nodes: {p: [1000, 500]}
    edges: [{id: e, from: p, to: p, kind: wall, arc: {sagitta_mm: 100}}]
    fixtures: [{id: f, kind: toilet, space: s, center: [1000, 500], front_deg: 30}]
    equipment: [{id: q, type: light, mount: {kind: ceiling, space: s, at: [1000, 500]}}]
    spaces: [{id: s, kind: stairs, boundary: [p], spec: {run: {from: [1000, 500], to: [1000, 500]}}}]`;

  // Mirror (x -> -x), then rotate counter-clockwise, then add at = [5000, 7000].
  it.each([
    [false, 0, [6000n, 7500n], 30n, 100n],
    [false, 90, [4500n, 8000n], 120n, 100n],
    [false, 180, [4000n, 6500n], 210n, 100n],
    [false, 270, [5500n, 6000n], 300n, 100n],
    [true, 0, [4000n, 7500n], 150n, -100n],
    [true, 90, [4500n, 6000n], 240n, -100n],
    [true, 180, [6000n, 6500n], 330n, -100n],
    [true, 270, [5500n, 8000n], 60n, -100n],
  ])("mirror %s, rotation %i", (mirror, rotation, point, front, sagitta) => {
    const out = levelOf(top, `include: [{component: c, as: k, at: [5000, 7000], rotation_deg: ${rotation}, mirror: ${mirror}}]`);
    expect(out.nodes).toEqual({ k_p: point });
    expect((out.edges as Doc[])[0]!.arc).toEqual({ sagitta_mm: sagitta });
    expect((out.fixtures as Doc[])[0]).toMatchObject({ center: point, front_deg: front });
    expect(((out.equipment as Doc[])[0]!.mount as Doc).at).toEqual(point);
    expect(((out.spaces as Doc[])[0]!.spec as Doc).run).toEqual({ from: point, to: point });
  });

  // S9: the expected direction turns the unit vector of front_deg as geometry turns, so it does not
  // repeat the evaluator's angle arithmetic.
  it("turns front_deg the same way as the geometry, for both mirror values and all four rotations", () => {
    const rad = (deg: number) => (deg * Math.PI) / 180;
    for (const mirror of [false, true]) {
      for (const rotation of [0, 90, 180, 270] as const) {
        for (const front of [0, 30, 90, 135, 270]) {
          const comp = `components:\n  c: {fixtures: [{id: f, kind: toilet, space: s, center: [0, 0], front_deg: ${front}}]}`;
          const out = levelOf(comp, `include: [{component: c, as: k, rotation_deg: ${rotation}, mirror: ${mirror}}]`);
          const turned = (out.fixtures as Doc[])[0]!.front_deg;
          const label = `mirror ${mirror}, rotation ${rotation}, front_deg ${front}`;
          // SPEC 4.12: front_deg is an integer of 0 or more.
          expect(typeof turned === "bigint" && turned >= 0n && turned < 360n, `${label}: ${String(turned)}`).toBe(true);
          const [vx, vy] = transformVector([Math.cos(rad(front)), Math.sin(rad(front))], mirror, rotation);
          expect(Math.cos(rad(Number(turned))), label).toBeCloseTo(vx, 12);
          expect(Math.sin(rad(Number(turned))), label).toBeCloseTo(vy, 12);
        }
      }
    }
  });

  it.each([
    [270, 0, 270n],
    [90, 270, 0n],
  ])("mirrored front_deg %i with rotation %i is exactly %s", (front, rotation, turned) => {
    const comp = `components:\n  c: {fixtures: [{id: f, kind: toilet, space: s, center: [0, 0], front_deg: ${front}}]}`;
    const out = levelOf(comp, `include: [{component: c, as: k, rotation_deg: ${rotation}, mirror: true}]`);
    expect((out.fixtures as Doc[])[0]!.front_deg).toBe(turned);
  });

  it("keeps offsets, heights, and decimal coordinates exact", () => {
    const body = "nodes: {p: [0.5, 0]}\nopenings: [{id: o, edge: e, offset_mm: 100, height_mm: 900}]";
    const out = levelOf(`components:\n  c: {${body.replace("\n", ", ")}}`, "include: [{component: c, as: k, rotation_deg: 90, mirror: true}]");
    expect(out.nodes).toEqual({ k_p: [0n, "-1/2"] });
    expect(out.openings).toEqual([{ id: "k_o", edge: "e", offset_mm: 100n, height_mm: 900n }]);
  });

  it("nested includes compose the transforms", () => {
    const nested = "components:\n  a: {nodes: {p: [1, 0]}}\n  b: {include: [{component: a, as: x, at: [10, 0], rotation_deg: 90}]}";
    expect(levelOf(nested, "include: [{component: b, as: k, at: [100, 0], mirror: true}]").nodes).toEqual({ k_x_p: [90n, 1n] });
  });
});

describe("order of added elements (S33)", () => {
  it("puts component elements after the including body's, in include order, nested ones after their includer's", () => {
    const top = `components:
  c:
    params: {n: {}}
    nodes: {"p{n}": ['=n', 0]}
    equipment: [{id: "q{n}", type: light}]
    include: [{component: d, as: "d{n}"}]
  d:
    equipment: [{id: inner, type: light}]`;
    const body = `nodes: {z: [0, 0]}
equipment: [{id: first, type: light}]
include:
  - {component: c, as: k2, params: {n: 2}}
  - {component: c, as: k1, params: {n: 1}}`;
    const out = levelOf(top, body);
    expect(Object.keys(out.nodes as Doc)).toEqual(["z", "k2_p2", "k1_p1"]);
    expect((out.equipment as Doc[]).map((q) => q.id)).toEqual(["first", "k2_q2", "k2_d2_inner", "k1_q1", "k1_d1_inner"]);
  });
});

describe("external libraries (S34, S35, S43, S71, S84, S90)", () => {
  const LIB = `madori_library: "1.0"
components:
  inner:
    params: {x: {default: 7}}
    nodes: {p: ['=x', 0]}
  outer:
    nodes: {o: [0, 0]}
    include: [{component: inner, as: i, at: [100, 0], params: {x: 3}}]
`;
  const doc = (hash: string, path = "libs/l.yaml") =>
    src(`imports:\n  lx: {path: ${path}, sha256: "${hash}"}`, "include: [{component: lx.outer, as: k}]");

  it("reads the library through readFile, relative to the entry, and records its SHA-256", () => {
    const seen: string[] = [];
    const files: Record<string, string> = { "proj/doc.yaml": doc(sha(LIB), "../shared/./l.yaml"), "shared/l.yaml": LIB };
    const r = evaluate("proj/doc.yaml", {
      readFile: (p) => {
        seen.push(p);
        return Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined;
      },
    });
    if (!r.ok) throw new Error(r.error.message);
    const out = plain(r.doc) as Doc;
    expect(seen).toEqual(["proj/doc.yaml", "shared/l.yaml"]);
    expect(level(out).nodes).toEqual({ k_o: [0n, 0n], k_i_p: [103n, 0n] });
    expect((out.provenance as Doc).imports).toEqual({ lx: sha(LIB) });
  });

  it("a component of the same library is included by name alone", () => {
    expect(level(ok({ "doc.yaml": doc(sha(LIB)), "libs/l.yaml": LIB })).nodes).toEqual({ k_o: [0n, 0n], k_i_p: [103n, 0n] });
  });

  it("a bare name inside a library does not reach a document component", () => {
    const lib = 'madori_library: "1.0"\ncomponents:\n  outer: {include: [{component: c, as: i}]}\n';
    const text = src(`components:\n  c: {nodes: {p: [0, 0]}}\nimports:\n  lx: {path: l.yaml, sha256: "${sha(lib)}"}`, "include: [{component: lx.outer, as: k}]");
    expect(fail({ "doc.yaml": text, "l.yaml": lib })).toEqual({ code: "EVL-08", path: ["components", "lx.outer", "include", 0] });
  });

  it("a SHA-256 that does not match is EVL-09", () => {
    expect(fail({ "doc.yaml": doc(sha(LIB + " ")), "libs/l.yaml": LIB })).toEqual({ code: "EVL-09", path: ["imports", "lx"] });
  });

  it("a missing library is EVL-09", () => {
    expect(fail({ "doc.yaml": doc(sha(LIB)) })).toEqual({ code: "EVL-09", path: ["imports", "lx"] });
  });

  it.each([
    ["without madori_library", "components: {}\n"],
    ["with another version", 'madori_library: "2.0"\ncomponents: {}\n'],
    ["that is not a table", "- 1\n"],
  ])("a library %s is EVL-09", (_name, lib) => {
    expect(fail({ "doc.yaml": doc(sha(lib)), "libs/l.yaml": lib })).toEqual({ code: "EVL-09", path: ["imports", "lx"] });
  });

  it("a library component does not see the document parameters", () => {
    const lib = 'madori_library: "1.0"\ncomponents:\n  c: {nodes: {p: ["=w", 0]}}\n';
    const text = src(`params: {w: 910}\nimports:\n  lx: {path: l.yaml, sha256: "${sha(lib)}"}`, "include: [{component: lx.c, as: k}]");
    expect(fail({ "doc.yaml": text, "l.yaml": lib })).toEqual({ code: "EVL-02", path: ["components", "lx.c", "nodes", "p", 0] });
  });

  it("a library parameter default does not see the document parameters either", () => {
    const lib = 'madori_library: "1.0"\ncomponents:\n  c: {params: {a: {default: "=w"}}, nodes: {p: ["=a", 0]}}\n';
    const text = src(`params: {w: 910}\nimports:\n  lx: {path: l.yaml, sha256: "${sha(lib)}"}`, "include: [{component: lx.c, as: k}]");
    expect(fail({ "doc.yaml": text, "l.yaml": lib })).toEqual({ code: "EVL-02", path: ["components", "lx.c", "params", "a"] });
  });
});

describe("invalid include values (S88)", () => {
  const C = "components:\n  c: {nodes: {p: [0, 0]}}";
  it.each([
    ["rotation_deg: 45", INCLUDE],
    ["rotation_deg: '90'", INCLUDE],
    ["at: [0]", INCLUDE],
    ["at: [0, 0, 0]", INCLUDE],
    ["at: [0.5, 0]", INCLUDE],
    ["at: [true, 0]", INCLUDE],
    ["at: 5", INCLUDE],
    ["mirror: 1", INCLUDE],
    ["as: K1", [...INCLUDE, "as"]],
    ["as: 1", [...INCLUDE, "as"]],
  ])("%s is EVL-03", (field, path) => {
    const entry = field.startsWith("as:") ? `component: c, ${field}` : `component: c, as: k, ${field}`;
    expect(fail({ "doc.yaml": src(C, `include: [{${entry}}]`) })).toEqual({ code: "EVL-03", path });
  });
});

describe("component bodies (S89)", () => {
  it.each(["levels", "rules", "id", "repeat"])("%s in a component body is EVL-12", (field) => {
    const top = `components:\n  c: {nodes: {p: [0, 0]}, ${field}: []}`;
    expect(fail({ "doc.yaml": src(top, "include: [{component: c, as: k}]") })).toEqual({
      code: "EVL-12",
      path: ["components", "c", field],
    });
  });

  it("a component name that is not an id is EVL-12", () => {
    expect(fail({ "doc.yaml": 'madori: "1.0"\ncomponents:\n  Box: {}\n' })).toEqual({ code: "EVL-12", path: ["components", "Box"] });
  });
});

describe("inputs the reference crashes on (plan section 3.4, component details)", () => {
  const C = "components:\n  c: {nodes: {p: [0, 0]}}";
  it.each([
    ["rotation_deg: false", "EVL-03", src(C, "include: [{component: c, as: k, rotation_deg: false}]"), INCLUDE],
    ["a component body that is a number", "EVL-12", src("components:\n  c: 5", "include: [{component: c, as: k}]"), ["components", "c"]],
    ["an import that is a number", "EVL-09", src("imports:\n  lx: 1", "nodes: {}"), ["imports", "lx"]],
    ["an include without component", "EVL-03", src(C, "include: [{as: k}]"), INCLUDE],
  ])("%s is %s", (_name, code, text, path) => {
    expect(fail({ "doc.yaml": text })).toEqual({ code, path });
  });
});

function fixtureFiles(kind: string): string[] {
  return readdirSync(join("conformance/fixtures", kind))
    .filter((f) => f.endsWith(".json"))
    .sort();
}

const diverged = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));

function check(kind: string, file: string, adapter: Adapter): void {
  const id = `${kind}/${file}`;
  const fixture = parseFixture(id, readFileSync(join("conformance/fixtures", kind, file), "utf8"));
  const verdict = compareResult(fixture, adapter(fixture.input));
  if (diverged.has(id)) expect(verdict.match).toBe(false);
  else expect(verdict.match ? "match" : verdict.reason).toBe("match");
}

describe("rename and transform fixtures (S31, S32)", () => {
  it.each(fixtureFiles("rename"))("rename/%s", (file) => check("rename", file, renameAdapter));
  it.each(fixtureFiles("transform"))("transform/%s", (file) => check("transform", file, transformAdapter));
});

const uses = (text: string, feature: string) => new RegExp(`(^|[\\s{,])${feature}:`, "m").test(text);

const componentFixtures = fixtureFiles("evaluate").filter((file) => {
  const fixture = JSON.parse(readFileSync(join("conformance/fixtures/evaluate", file), "utf8")) as {
    input: { entry: string; files: Record<string, string> };
  };
  const text = fixture.input.files[fixture.input.entry]!;
  return ["components", "imports", "include"].some((f) => uses(text, f));
});

describe("evaluate fixtures with components or libraries (S30-S35, S84, S88-S90)", () => {
  it("exist", () => expect(componentFixtures.length).toBeGreaterThanOrEqual(40));
  it.each(componentFixtures)("%s", (file) => check("evaluate", file, evaluateAdapter));
});

describe("the at: [0] divergence (S88, plan section 8)", () => {
  it("is EVL-03 at the include entry where the reference crashes", () => {
    const fixture = JSON.parse(readFileSync("conformance/fixtures/evaluate/case-components-at_one_coordinate.json", "utf8")) as {
      input: { files: Record<string, string> };
    };
    const files = { ...fixture.input.files, "doc.yaml": fixture.input.files["case.src.yaml"]! };
    expect(fail(files)).toEqual({ code: "EVL-03", path: INCLUDE });
  });
});

describe("node ids from inclusion (evaluate-fixes S5)", () => {
  const C = "params: {s: p}\ncomponents:\n  pt: {nodes: {p: [0, 0]}}";

  it("rejects an included node id the level already uses with EVL-17", () => {
    expect(fail({ "doc.yaml": src(C, "nodes: {c_p: [5, 5]}\ninclude: [{component: pt, as: c}]") })).toEqual({ code: "EVL-17", path: INCLUDE });
    expect(fail({ "doc.yaml": src(C, "nodes: {'c_{s}': [5, 5]}\ninclude: [{component: pt, as: c}]") })).toEqual({
      code: "EVL-17",
      path: INCLUDE,
    });
  });

  it("rejects two inclusions under one as with EVL-17", () => {
    expect(fail({ "doc.yaml": src(C, "include: [{component: pt, as: c}, {component: pt, as: c}]") })).toEqual({
      code: "EVL-17",
      path: [...LEVEL, "include", 1],
    });
  });

  it("keeps distinct ids", () => {
    expect(levelOf(C, "nodes: {'{s}': [5, 5]}\ninclude: [{component: pt, as: c}, {component: pt, as: d}]").nodes).toEqual({
      p: [5n, 5n],
      c_p: [0n, 0n],
      d_p: [0n, 0n],
    });
  });
});

function caseFiles(id: string): Record<string, string> {
  const fixture = JSON.parse(readFileSync(join("conformance/fixtures", `${id}.json`), "utf8")) as { input: { files: Record<string, string> } };
  return { ...fixture.input.files, "doc.yaml": fixture.input.files["case.src.yaml"]! };
}

describe("component parameters named like text fields (evaluate-fixes S6, S8)", () => {
  it("evaluates parameters name and size given =2*m, where the reference crashes", () => {
    const top = "params: {m: 910}\ncomponents:\n  pt:\n    params: {name: {}, line: {}}\n    nodes: {p: [=name, =line]}";
    expect(levelOf(top, "include: [{component: pt, as: c, params: {name: =2*m, line: =m}}]").nodes).toEqual({ c_p: [1820n, 910n] });
    expect(level(ok(caseFiles("evaluate/case-components-param_named_like_text"))).nodes).toEqual({ c_p: [1820n, 1820n] });
  });

  it("evaluates the default =2*m of a parameter named name or line, where the reference crashes", () => {
    const top = "params: {m: 910}\ncomponents:\n  pt:\n    params: {line: {default: =2*m}}\n    nodes: {p: [=line, 0]}";
    expect(levelOf(top, "include: [{component: pt, as: c}]").nodes).toEqual({ c_p: [1820n, 0n] });
    expect(level(ok(caseFiles("evaluate/case-components-default_named_like_text"))).nodes).toEqual({ c_p: [1820n, 0n] });
  });

  it("keeps = in a text field of the component body, and fills its templates (S8)", () => {
    const top = "params: {m: 910}\ncomponents:\n  pt:\n    params: {name: {}}\n    spaces: [{id: s, name: =name, label: '{name}'}]";
    expect(levelOf(top, "include: [{component: pt, as: c, params: {name: =2*m}}]").spaces).toEqual([
      { id: "c_s", name: "=name", label: "1820" },
    ]);
  });
});

describe("the order of component defaults (evaluate-fixes, SPEC 5.5)", () => {
  const comp = (params: string) => `params: {as_of: "2026-12-14", w: 1}\ncomponents:\n  pt:\n    params: ${params}\n    nodes: {p: [=a, 0]}`;

  it("reads the component's own as_of and w declared after the defaults that use them", () => {
    // age: 2019-12 to the component's as_of 2030-01-01 is ten years; x reads the component's w, not the document's.
    expect(level(ok(caseFiles("evaluate/case-components-default_order"))).nodes).toEqual({ c_p: [10n, 500n] });
  });

  it.each([
    ["a template", `{a: {default: "{b}"}, b: {default: 7}}`, `{b: {default: 7}, a: {default: "{b}"}}`, { c_p: ["7", 0n] }],
    [
      "cases",
      "{a: {default: {cases: [{when: =b > 0, then: 1}, {else: 2}]}}, b: {default: 5}}",
      "{b: {default: 5}, a: {default: {cases: [{when: =b > 0, then: 1}, {else: 2}]}}}",
      { c_p: [1n, 0n] },
    ],
  ])("reads b in a default written as %s, in either declaration order", (_form, before, after, nodes) => {
    expect(levelOf(comp(before), "include: [{component: pt, as: c}]").nodes).toEqual(nodes);
    expect(levelOf(comp(after), "include: [{component: pt, as: c}]").nodes).toEqual(nodes);
  });

  it("reads b, declared later, in a template default and a cases default, where the reference reports EVL-02", () => {
    expect(level(ok(caseFiles("evaluate/case-components-default_template_order"))).nodes).toEqual({ c_p7: [0n, 0n] });
    expect(level(ok(caseFiles("evaluate/case-components-default_cases_order"))).nodes).toEqual({ c_p: [1n, 0n] });
  });

  it("reports a default that does not parse with EVL-01 where it is written", () => {
    expect(fail({ "doc.yaml": src(comp("{a: {default: '=1 +'}}"), "include: [{component: pt, as: c}]") })).toEqual({
      code: "EVL-01",
      path: ["components", "pt", "params", "a"],
    });
  });

  it("reads a given parameter declared after the default that uses it", () => {
    expect(levelOf(comp("{a: {default: =b + 1}, b: {}}"), "include: [{component: pt, as: c, params: {b: 2}}]").nodes).toEqual({ c_p: [3n, 0n] });
  });

  it("is EVL-04 for defaults that read each other, also through as_of", () => {
    expect(fail({ "doc.yaml": src(comp("{a: {default: =b}, b: {default: =a}}"), "include: [{component: pt, as: c}]") })).toEqual({
      code: "EVL-04",
      path: ["components", "pt", "params", "a"],
    });
    const asOf = comp(`{a: {default: '=years_since("2019-12")'}, as_of: {default: =a}}`);
    expect(fail({ "doc.yaml": src(asOf, "include: [{component: pt, as: c}]") })).toEqual({
      code: "EVL-04",
      path: ["components", "pt", "params", "a"],
    });
  });

  it("lets a parameter named as_of set the date years_since reads inside the component (SPEC 5.6)", () => {
    const top = comp(`{as_of: {default: "2026-12-14"}, a: {default: '=years_since("2020-01")'}}`);
    expect(levelOf(top, "include: [{component: pt, as: c, params: {as_of: '2030-01-01'}}]").nodes).toEqual({ c_p: [10n, 0n] });
    expect(levelOf(top, "include: [{component: pt, as: c}]").nodes).toEqual({ c_p: [6n, 0n] });
  });

  it("does not give a library component the document's as_of (SPEC 5.10): EVL-11", () => {
    const lib = 'madori_library: "1.0"\ncomponents:\n  pt:\n    nodes:\n      p: [\'=years_since("2019-12")\', 0]\n';
    const text = src(`params: {as_of: "2026-12-14"}\nimports:\n  mx: {path: l.yaml, sha256: "${sha(lib)}"}`, "include: [{component: mx.pt, as: c}]");
    expect(fail({ "doc.yaml": text, "l.yaml": lib })).toEqual({ code: "EVL-11", path: ["components", "mx.pt", "nodes", "p", 0] });
  });
});

describe("params written as cases (evaluate-fixes S22)", () => {
  const C = (big: boolean) => `params: {big: ${big}, m: 910}\ncomponents:\n  pt:\n    params: {w: {}}\n    nodes: {p: [=w, 0]}`;
  const given = (then: string, otherwise: string) => `include: [{component: pt, as: c, params: {cases: [{when: =big, then: ${then}}, {else: ${otherwise}}]}}]`;

  it("gives the parameters of the branch chosen, where the reference reports EVL-08", () => {
    expect(level(ok(caseFiles("evaluate/case-components-include_params_cases"))).nodes).toEqual({ c_p: [1n, 0n] });
    expect(levelOf(C(true), given("{w: =2*m}", "{w: 2}")).nodes).toEqual({ c_p: [1820n, 0n] });
    expect(levelOf(C(false), given("{w: 1}", "{w: =m}")).nodes).toEqual({ c_p: [910n, 0n] });
  });

  it("checks only the branch chosen for parameters the component does not have (EVL-08)", () => {
    expect(levelOf(C(true), given("{w: 1}", "{zz: 2}")).nodes).toEqual({ c_p: [1n, 0n] });
    expect(fail({ "doc.yaml": src(C(true), given("{w: 1, zz: 2}", "{w: 2}")) })).toEqual({
      code: "EVL-08",
      path: [...INCLUDE, "params", "cases", 0, "then", "zz"],
    });
  });
});

describe("params inside a default (evaluator-dedupe S11)", () => {
  // A default is read under no field, so a params key in it is the field, not parameter names: its name
  // is text and names no parameter, and the walk rejects it with EVL-12 below the top of the document.
  const comp = (params: string) => `components:\n  pt:\n    params: ${params}\n    nodes: {p: [0, 0]}`;

  it.each([
    ["{a: {default: {params: {name: '=b'}}}, b: {default: '=a'}}", "a"],
    ["{b: {default: {params: {name: '=b'}}}}", "b"],
  ])("rejects the default of %s with EVL-12 at its params when it is used", (params, k) => {
    expect(fail({ "doc.yaml": src(comp(params), "include: [{component: pt, as: c}]") })).toEqual({
      code: "EVL-12",
      path: ["components", "pt", "params", k, "params"],
    });
  });

  it("leaves a default that is not used unread", () => {
    expect(levelOf(comp("{b: {default: {params: {name: '=b'}}}}"), "include: [{component: pt, as: c, params: {b: 1}}]").nodes).toEqual({
      c_p: [0n, 0n],
    });
  });
});
