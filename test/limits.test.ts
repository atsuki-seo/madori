import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { applyChanges, type Data, type DataMap, evaluate, type EvalResult } from "../src/core/index.ts";
import { BEYOND_SPEC } from "../src/core/expr/limits.ts";
import type { Source } from "../src/core/evaluate/load.ts";
import { evalParams } from "../src/core/evaluate/params.ts";
import { Rational } from "../src/core/num/rational.ts";

const encoder = new TextEncoder();

function run(doc: string, others: Record<string, string> = {}): EvalResult {
  const files: Record<string, string> = { ...others, "/d.yaml": doc };
  return evaluate("/d.yaml", { readFile: (p) => (Object.hasOwn(files, p) ? encoder.encode(files[p]!) : undefined) });
}

function ok(doc: string, others: Record<string, string> = {}): DataMap {
  const r = run(doc, others);
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code} at ${JSON.stringify(r.error.path)}: ${r.error.message}`);
  return r.doc;
}

function rejected(doc: string, others: Record<string, string> = {}): { code: string; path: readonly (string | number)[] } {
  const r = run(doc, others);
  if (r.ok) throw new Error("expected an error, got ok");
  return { code: r.error.code, path: r.error.path };
}

const H = 'madori: "1.0"\n';
const site = (x: string) => `${H}site: {x: ${JSON.stringify(x)}}\n`;
const siteX = (doc: string): Data => (ok(doc).site as DataMap).x!;

// A level of one unit type that includes `include`, after `components`.
function plan(components: string, include: string, extra = ""): string {
  return `${H}components:\n${components}buildings:\n  - id: b\n    unit_types:\n      - id: t\n        levels:\n          - id: l\n${extra}            include:\n${include}`;
}

// Each form nests `n` deep: n operators, calls, or pairs of parentheses on the way to the innermost value.
const FORMS: Record<string, { make: (n: number) => string; value: Data }> = {
  parentheses: { make: (n) => `${"(".repeat(n)}1${")".repeat(n)}`, value: 1n },
  not: { make: (n) => `${"not ".repeat(n)}true`, value: true },
  "unary minus": { make: (n) => `${"-".repeat(n)}1`, value: 1n },
  calls: { make: (n) => `${"abs(".repeat(n)}1${")".repeat(n)}`, value: 1n },
  if: { make: (n) => `${"if(true, ".repeat(n)}1${", 0)".repeat(n)}`, value: 1n },
  "a + chain": { make: (n) => `1${"+1".repeat(n)}`, value: 257n },
  "an and chain": { make: (n) => `true${" and true".repeat(n)}`, value: true },
  "an or chain": { make: (n) => `false${" or true".repeat(n)}`, value: true },
};

describe("expression depth (S1, S2)", () => {
  for (const [name, { make, value }] of Object.entries(FORMS)) {
    it(`evaluates ${name} 256 deep and rejects 257 with EVL-01 at the expression`, () => {
      expect(siteX(site(`=${make(256)}`))).toEqual(value);
      expect(rejected(site(`=${make(257)}`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
      expect(rejected(`${H}params: {a: ${JSON.stringify(`=${make(257)}`)}}\n`)).toEqual({ code: "EVL-01", path: ["params", "a"] });
    });
  }

  it("counts different forms nested in one another together", () => {
    const mixed = (n: number) => `${"abs(-(".repeat(n)}1${"))".repeat(n)}`;
    expect(siteX(site(`=${mixed(85)}+0`))).toBe(1n);
    expect(rejected(site(`=${mixed(86)}`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
  });

  // A rule's when, a component's parameter, and a repeat's range each parse their expression elsewhere.
  const house = readFileSync("spec/examples/house.yaml", "utf8");
  const rule = (when: string) => `${house}\nrules:\n  - {id: r, when: ${JSON.stringify(`=${when}`)}, add: []}\n`;
  const component = (value: string) =>
    plan(`  c:\n    params: {v: {}}\n    nodes: {p: [0, 0]}\n`, `              - {component: c, as: a, params: {v: ${JSON.stringify(`=${value}`)}}}\n`);
  const range = (end: string) => `${H}site: {x: [{repeat: {i: ${JSON.stringify(`1..${end}`)}}, y: =i}]}\n`;

  it("evaluates 256 deep and rejects 257 with EVL-01 in a rule's when, a component parameter, and a repeat range", () => {
    expect(ok(rule(FORMS.not!.make(256))).provenance).toMatchObject({ rules_applied: { r: ["unit_1"] } });
    expect(() => ok(component(FORMS.calls!.make(256)))).not.toThrow();
    expect(siteX(range(FORMS.parentheses!.make(256)))).toEqual([{ y: 1n }]);
    for (const [name, { make }] of Object.entries(FORMS)) {
      expect(rejected(rule(make(257))), name).toEqual({ code: "EVL-01", path: ["rules", 0, "when"] });
      expect(rejected(component(make(257))), name).toEqual({
        code: "EVL-01",
        path: ["buildings", 0, "unit_types", 0, "levels", 0, "include", 0, "params", "v"],
      });
      expect(rejected(range(make(257))), name).toEqual({ code: "EVL-01", path: ["site", "x", 0, "repeat"] });
    }
  });

  it("counts a chain inside a call or parentheses with the call or the parentheses", () => {
    const sum = (terms: number) => Array(terms).fill("1").join("+");
    expect(siteX(site(`=abs(${sum(256)})`))).toBe(256n);
    expect(siteX(site(`=(${sum(256)})`))).toBe(256n);
    expect(rejected(site(`=abs(${sum(257)})`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
    expect(rejected(site(`=(${sum(257)})`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
    // Each call or pair of parentheses holds a 250-term chain, 200 deep: 50,000 nested operations.
    let calls = "1";
    let parens = "1";
    for (let i = 0; i < 200; i++) {
      calls = `abs(${calls}${"+1".repeat(250)})`;
      parens = `(${parens}${"+1".repeat(250)})`;
    }
    expect(rejected(site(`=${calls}`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
    expect(rejected(site(`=${parens}`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
  });

  it("rejects a 10,000-term sum with EVL-01, not a stack overflow", () => {
    expect(rejected(site(`=${Array(10_000).fill("1").join("+")}`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
  });

  it("rejects an expression 20,000 deep with EVL-01 in a template too", () => {
    expect(rejected(site(`{${"(".repeat(20_000)}1${")".repeat(20_000)}}`))).toEqual({ code: "EVL-01", path: ["site", "x"] });
  });
});

describe("the size of numbers (S3)", () => {
  // p_k = 2^(2^k); their product p15 * ... * p0 is 2^65535, which needs exactly 65,536 bits.
  const powers = Array.from({ length: 16 }, (_, k) => (k === 0 ? "  p0: 2\n" : `  p${k}: =p${k - 1}*p${k - 1}\n`)).join("");
  const big = Array.from({ length: 16 }, (_, k) => `p${15 - k}`).join("*");
  const doc = (x: string) => `${H}params:\n${powers}  big: =${big}\nsite: {x: ${JSON.stringify(x)}}\n`;

  it("keeps a numerator of exactly 65,536 bits, positive or negative", () => {
    expect(siteX(doc("=big"))).toBe(2n ** 65535n);
    expect(siteX(doc("=0-big"))).toBe(-(2n ** 65535n));
  });

  it("rejects a numerator of 65,537 bits with EVL-03", () => {
    expect(rejected(doc("=big*2"))).toEqual({ code: "EVL-03", path: ["site", "x"] });
    expect(rejected(doc("=(0-big)*2"))).toEqual({ code: "EVL-03", path: ["site", "x"] });
    expect(rejected(doc("=big+big"))).toEqual({ code: "EVL-03", path: ["site", "x"] });
  });

  it("keeps a denominator of exactly 65,536 bits and rejects one of 65,537", () => {
    expect(siteX(doc("=1/big"))).toEqual(Rational.of(1n, 2n ** 65535n));
    expect(rejected(doc("=1/big/2"))).toEqual({ code: "EVL-03", path: ["site", "x"] });
  });

  it("rejects squaring 25 times, which once ran out of BigInt size", () => {
    const squares = Array.from({ length: 26 }, (_, k) => (k === 0 ? "  q0: 3\n" : `  q${k}: =q${k - 1}*q${k - 1}\n`)).join("");
    const r = rejected(`${H}params:\n${squares}`);
    expect(r.code).toBe("EVL-03");
    expect(r.path).toEqual(["params", "q16"]);
  });
});

// A written exponent of 4,000 is read; one of 4,001 is the reader's EVL-12, which a change document
// reports as CHG-01 and its base as CHG-04. The bound keeps 10^exponent cheap to compute.
describe("decimal exponents (exact-literals S4)", () => {
  const files = (all: Record<string, string>) => (p: string) => (Object.hasOwn(all, p) ? encoder.encode(all[p]!) : undefined);
  const error = (r: EvalResult) => {
    if (r.ok) throw new Error("expected an error, got ok");
    expect(r.error.message).toContain("is beyond ±4000");
    expect(r.error.message).toContain(BEYOND_SPEC);
    return { code: r.error.code, path: r.error.path };
  };
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  it("reads exponents of ±4,000 in a document and a --param value", () => {
    expect(ok(`${H}site: {v: 1e4000, w: -1.5E-4000}\n`).site).toEqual({ v: 10n ** 4000n, w: Rational.of(-15n, 10n ** 4001n) });
    const r = evaluate("/d.yaml", { readFile: files({ "/d.yaml": `${H}params: {p: 0}\nsite: {v: =p}\n` }), params: { p: "1e-4000" } });
    expect(r.ok && (r.doc.site as DataMap).v).toEqual(Rational.of(1n, 10n ** 4000n));
  });

  it.each(["1e4001", "1e-4001", "-2.5e+4001"])("rejects %s in a document with EVL-12", (text) => {
    expect(error(run(`${H}site: {v: ${text}}\n`))).toEqual({ code: "EVL-12", path: [] });
  });

  it("rejects an exponent of 4,001 in a --param value at the parameter", () => {
    const r = evaluate("/d.yaml", { readFile: files({ "/d.yaml": `${H}params: {p: 0}\n` }), params: { p: "1e4001" } });
    expect(error(r)).toEqual({ code: "EVL-12", path: ["params", "p"] });
  });

  it("rejects an exponent of 4,001 in a library at its import", () => {
    const lib = 'madori_library: "1.0"\ncomponents:\n  c: {nodes: {p: [1e4001, 0]}}\n';
    const doc = `${H}imports:\n  lx: {path: lib.yaml, sha256: "${sha(lib)}"}\n`;
    expect(error(run(doc, { "/lib.yaml": lib }))).toEqual({ code: "EVL-12", path: ["imports", "lx"] });
  });

  it("rejects an exponent of 4,001 in a change document with CHG-01 and in its base with CHG-04", () => {
    const base = `${H}site: {v: 1e4001}\n`;
    const changes = (b: string, value: string) =>
      `madori_changes: "1.0"\nbase: {path: b.yaml, sha256: "${sha(b)}"}\nchanges:\n  - {op: set, target: x, path: v, value: ${value}}\n`;
    const plainBase = `${H}site: {v: 1}\n`;
    expect(error(applyChanges("/c.yaml", { readFile: files({ "/c.yaml": changes(plainBase, "1e4001"), "/b.yaml": plainBase }) }))).toEqual({
      code: "CHG-01",
      path: [],
    });
    expect(error(applyChanges("/c.yaml", { readFile: files({ "/c.yaml": changes(base, "1"), "/b.yaml": base }) }))).toEqual({
      code: "CHG-04",
      path: ["base"],
    });
  });
});

describe("template width and length (S4)", () => {
  it("pads to a width of 1,000 and rejects 1,001 with EVL-07", () => {
    expect(siteX(site("{1:1000}"))).toBe(`${" ".repeat(999)}1`);
    expect(siteX(site("{1:01000}"))).toBe(`${"0".repeat(999)}1`);
    expect(siteX(site("{-1:01000}"))).toBe(`-${"0".repeat(998)}1`);
    for (const t of ["{1:1001}", "{1:01001}", "{1:00000000001001}", "{1:0999999999}"]) {
      expect(rejected(site(t)), t).toEqual({ code: "EVL-07", path: ["site", "x"] });
    }
  });

  it("gives 1,000,000 characters from one template and rejects 1,000,001 with EVL-07", () => {
    expect((siteX(site("{1:1000}".repeat(1000))) as string).length).toBe(1_000_000);
    expect(rejected(site(`${"{1:1000}".repeat(1000)}x`))).toEqual({ code: "EVL-07", path: ["site", "x"] });
    expect(rejected(site("{1:1000}".repeat(540_000)))).toEqual({ code: "EVL-07", path: ["site", "x"] });
  });

  it("rejects a template that repeats a long parameter with EVL-07", () => {
    const doc = `${H}params: {s: ${JSON.stringify("x".repeat(1_000_000))}}\nsite: {x: ${JSON.stringify("{s}".repeat(600))}}\n`;
    expect(rejected(doc)).toEqual({ code: "EVL-07", path: ["site", "x"] });
  });
});

// c0 includes c1, ..., c{n-2} includes c{n-1}; the level includes c0, so the innermost include is n deep.
function chain(n: number, innermost: string): string {
  let s = "";
  for (let i = 0; i < n - 1; i++) s += `  c${i}:\n    include:\n      - {component: c${i + 1}, as: a}\n`;
  return `${s}  c${n - 1}:\n${innermost}`;
}

describe("include depth (S5)", () => {
  it("evaluates includes 64 deep and rejects 65 with EVL-12 at the 65th", () => {
    const doc = (n: number) => plan(chain(n, "    nodes: {p: [0, 0]}\n"), "              - {component: c0, as: a}\n");
    const level = (ok(doc(64)).buildings as DataMap[])[0]!.unit_types as DataMap[];
    expect(Object.keys((level[0]!.levels as DataMap[])[0]!.nodes as DataMap)).toEqual([`${"a_".repeat(64)}p`]);
    expect(rejected(doc(65))).toEqual({ code: "EVL-12", path: ["components", "c63", "include", 0] });
  });

  it("counts includes of library components, which include one another, toward the 64", () => {
    const lib = (n: number) => `madori_library: "1.0"\ncomponents:\n${chain(n, "    nodes: {p: [0, 0]}\n")}`;
    const doc = (n: number) => {
      const sha = createHash("sha256").update(lib(n)).digest("hex");
      const imports = `imports:\n  lx: {path: lib.yaml, sha256: "${sha}"}\n`;
      return [plan("", "              - {component: lx.c0, as: a}\n").replace("components:\n", imports), { "/lib.yaml": lib(n) }] as const;
    };
    expect(() => ok(...doc(64))).not.toThrow();
    expect(rejected(...doc(65))).toEqual({ code: "EVL-12", path: ["components", "c63", "include", 0] });
  });

  // In the resolved document the fixture's lists sit inside 9 collections: the document, buildings, the
  // building, unit_types, the type, levels, the level, fixtures, and the fixture.
  it("evaluates every expression form 256 deep inside includes 64 deep, and a result 256 deep", () => {
    const innermost = (lists: number, x: string) =>
      `    nodes: {p: [0, 0]}\n    fixtures: [{id: f, x: ${JSON.stringify(x)}, deep: ${"[".repeat(lists)}1${"]".repeat(lists)}}]\n`;
    const doc = (lists: number, x = "=1") => plan(chain(64, innermost(lists, x)), "              - {component: c0, as: a}\n");
    for (const [name, { make }] of Object.entries(FORMS)) {
      expect(() => ok(doc(247, `=${make(256)}`)), name).not.toThrow();
    }
    expect(rejected(doc(248))).toEqual({ code: "EVL-12", path: [] });
  });
});

describe("YAML depth", () => {
  // The document is one table and site.x another, so 254 lists make 256 nested collections.
  it("reads collections nested 256 deep and rejects 257 with EVL-12", () => {
    let x = siteX(`${H}site: {x: ${"[".repeat(254)}1${"]".repeat(254)}}\n`);
    let lists = 0;
    while (Array.isArray(x)) {
      lists++;
      x = x[0]!;
    }
    expect([lists, x]).toEqual([254, 1n]);
    expect(rejected(`${H}site: {x: ${"[".repeat(255)}1${"]".repeat(255)}}\n`)).toEqual({ code: "EVL-12", path: [] });
  });

  it("rejects deep block tables, nested cases, and deep ext with EVL-12", () => {
    let block = `${H}site:\n`;
    for (let i = 0; i < 3000; i++) block += `${" ".repeat(i + 1)}k${i}:\n`;
    let cases = "1";
    for (let i = 0; i < 3000; i++) cases = `{cases: [{else: ${cases}}]}`;
    for (const doc of [
      `${block}${" ".repeat(3001)}v\n`,
      `${H}site: {x: ${cases}}\n`,
      `${H}listing: {title: a, ext: ${"[".repeat(20_000)}${"]".repeat(20_000)}}\n`,
    ]) {
      expect(rejected(doc)).toEqual({ code: "EVL-12", path: [] });
    }
  });
});

describe("long chains without the call stack", () => {
  // The YAML library checks a table's keys for duplicates pairwise, so a source with 100,000 parameters
  // takes minutes to read; the chain is built as read source instead.
  it("evaluates a chain of 100,000 parameters, each referring to the previous or the next", () => {
    const chain = new Map<unknown, Source>([["p0", 7n]]);
    for (let i = 1; i < 100_000; i++) chain.set(`p${i}`, `=p${i - 1}`);
    expect(evalParams(chain, new Map())).toMatchObject({ p0: Rational.of(7n), p99999: Rational.of(7n) });
    // Evaluation starts from p0, the first name in sorted order, which here depends on all the others.
    const reversed = new Map<unknown, Source>([["p99999", 7n]]);
    for (let i = 0; i < 99_999; i++) reversed.set(`p${i}`, `=p${i + 1}`);
    expect(evalParams(reversed, new Map())).toMatchObject({ p0: Rational.of(7n), p99999: Rational.of(7n) });
  });

  it("still reports a cycle of parameters with EVL-04", () => {
    expect(rejected(`${H}params: {a: =b, b: =c, c: =a}\n`)).toEqual({ code: "EVL-04", path: ["params", "a"] });
  });

  it("expands a repeat of 5,000 variables, the first the outermost", () => {
    const vars = Array.from({ length: 5000 }, (_, i) => `{v${i}: "1..1"}`).join(", ");
    expect(siteX(`${H}site: {x: [{repeat: [${vars}], y: "=v0 + v4999"}]}\n`)).toEqual([{ y: 2n }]);
    expect(siteX(`${H}site: {x: [{repeat: [{a: "1..2"}, {b: "a..2"}], y: "{a}{b}"}]}\n`)).toEqual([
      { y: "11" },
      { y: "12" },
      { y: "22" },
    ]);
  });
});

// SPEC 5.6 limits the elements one document expands to 100,000. Each element is counted once, where
// it is made: by repeat or when (as before), and, inside an included component body, each written
// element of nodes, edges, spaces, openings, fixtures, and equipment, and each node of the table form.
describe("elements made by inclusion (S7, S8)", () => {
  const nodes = (n: number) => `{${Array.from({ length: n }, (_, i) => `n${i}: [0, 0]`).join(", ")}}`;
  // 100 include entries made by repeat, each including 999 nodes: 100 + 99,900 = 100,000.
  const hundred = (extra = "") =>
    plan(`  c:\n    nodes: ${nodes(999)}\n${extra}`, '              - {repeat: {i: "1..100"}, component: c, as: "c{i}"}\n');

  it("evaluates a document that expands to exactly 100,000 elements", () => {
    const lv = ((ok(hundred()).buildings as DataMap[])[0]!.unit_types as DataMap[])[0]!.levels as DataMap[];
    expect(Object.keys(lv[0]!.nodes as DataMap)).toHaveLength(99_900);
  });

  it("rejects the 100,001st element, made by an include, with EVL-06", () => {
    const doc = plan(
      `  c:\n    nodes: ${nodes(999)}\n  one:\n    nodes: {z: [0, 0]}\n`,
      '              - {repeat: {i: "1..100"}, component: c, as: "c{i}"}\n              - {component: one, as: o}\n',
    );
    expect(rejected(doc)).toEqual({ code: "EVL-06", path: ["components", "one", "nodes"] });
  });

  it("counts written array elements and elements under cases in a component body", () => {
    // 100 entries + 100 * (998 nodes + 1 edge under cases) = 100,000; one more written edge passes it.
    const body = (edges: string) => `  c:\n    nodes: ${nodes(998)}\n    edges: ${edges}\n`;
    const doc = (edges: string) => plan(body(edges), '              - {repeat: {i: "1..100"}, component: c, as: "c{i}"}\n');
    expect(() => ok(doc("{cases: [{else: [{id: e, from: n0, to: n1, kind: virtual}]}]}"))).not.toThrow();
    const over = doc("{cases: [{else: [{id: e, from: n0, to: n1, kind: virtual}, {id: f, from: n1, to: n2, kind: virtual}]}]}");
    expect(rejected(over).code).toBe("EVL-06");
  });

  it("counts an element made by repeat inside a component once, not again for the include", () => {
    // 1,000 entries + 1,000 * 99 edges made by repeat = 100,000.
    const doc = (n: number) =>
      plan(
        `  c:\n    edges: [{repeat: {k: "1..${n}"}, id: "e{k}", from: a, to: b, kind: virtual}]\n`,
        '              - {repeat: {i: "1..1000"}, component: c, as: "c{i}"}\n',
      );
    expect(() => ok(doc(99))).not.toThrow();
    expect(rejected(doc(100)).code).toBe("EVL-06");
  });

  // c0 ... c21 each include the next twice. Counting each include entry and each node in order, the
  // 100,001st element is an include entry of c20 with a node in c22, and of c21 without one.
  const doubling = (c22: string) => {
    let comps = "";
    for (let i = 0; i < 22; i++) comps += `  c${i}:\n    include:\n      - {component: c${i + 1}, as: a}\n      - {component: c${i + 1}, as: b}\n`;
    return plan(`${comps}  c22: ${c22}\n`, "              - {component: c0, as: a}\n");
  };

  it("stops a doubling include 22 levels deep at the limit", () => {
    expect(rejected(doubling("{nodes: {p: [0, 0]}}"))).toEqual({ code: "EVL-06", path: ["components", "c20", "include"] });
  }, 20_000);

  it("counts include entries, so a doubling include of empty components stops at the limit (S24)", () => {
    expect(rejected(doubling("{}"))).toEqual({ code: "EVL-06", path: ["components", "c21", "include"] });
  }, 20_000);

  it("counts the elements written outside components as before: not at all", () => {
    const doc = `${H}site: {x: [${Array(100_001).fill("1").join(", ")}]}\n`;
    expect((siteX(doc) as Data[]).length).toBe(100_001);
  });
});
