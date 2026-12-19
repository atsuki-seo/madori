import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { fileReader } from "../scripts/adapters/evaluate.ts";
import { parseFixture, type ValueObject } from "../scripts/lib/fixtures.ts";
import type { Data, MutableDataMap } from "../src/core/data/index.ts";
import rules from "../src/core/generated/rules.json" with { type: "json" };
import {
  applyChanges,
  build,
  type DataMap,
  evaluate,
  EvalError,
  type EvalResult,
  type ReadFile,
  RulesetError,
  validate,
} from "../src/core/index.ts";
import { parseSource, sourceToData } from "../src/core/evaluate/load.ts";
import { Rational } from "../src/core/num/rational.ts";
import schemas from "../src/core/generated/schemas.json" with { type: "json" };

const CODES = new Set(rules.map((r) => r.code));
const encoder = new TextEncoder();
const files = (table: Record<string, string>): ReadFile => (p) => (Object.hasOwn(table, p) ? encoder.encode(table[p]!) : undefined);
const MINIMAL = readFileSync("spec/examples/minimal_1k.yaml", "utf8");

function error(r: EvalResult): { code: string; path: readonly (string | number)[] } {
  if (r.ok) throw new Error("expected an error, got ok");
  expect(r.error).toBeInstanceOf(EvalError);
  return { code: r.error.code, path: r.error.path };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const readFsOrUndefined: ReadFile = (p) => {
  try {
    return readFileSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
};

describe("files that cannot be read (S9-S11)", () => {
  const throwing: ReadFile = () => {
    throw new Error("disk on fire");
  };
  const notBytes = (() => "text") as unknown as ReadFile;
  const otherViews = [
    () => new Uint16Array(encoder.encode('madori: "1.0"\n').buffer),
    () => new DataView(encoder.encode('madori: "1.0"\n').buffer),
  ] as unknown as ReadFile[];

  it("returns EVL-09 when the entry is missing, is not bytes, or readFile throws", () => {
    for (const readFile of [files({}), notBytes, throwing, ...otherViews]) {
      expect(error(evaluate("/d.yaml", { readFile }))).toEqual({ code: "EVL-09", path: [] });
    }
  });

  it("returns EVL-09 when an import is missing, not bytes, a directory, or readFile throws", () => {
    const dir = mkdtempSync(join(tmpdir(), "madori-api-"));
    dirs.push(dir);
    const doc = (path: string) => `madori: "1.0"\nimports:\n  mx: {path: ${JSON.stringify(path)}, sha256: "00"}\n`;
    const only = (text: string, other: ReadFile): ReadFile => (p) => (p === "/d.yaml" ? encoder.encode(text) : other(p));
    const cases: ReadFile[] = [
      files({ "/d.yaml": doc("lib.yaml") }),
      only(doc("lib.yaml"), (() => "madori_library: '1.0'") as unknown as ReadFile),
      only(doc("lib.yaml"), throwing),
      only(doc(dir), readFsOrUndefined),
      ...otherViews.map((view) => only(doc("lib.yaml"), view)),
    ];
    for (const readFile of cases) {
      expect(error(evaluate("/d.yaml", { readFile }))).toEqual({ code: "EVL-09", path: ["imports", "mx"] });
    }
  });

  it("returns CHG-01 when the change document cannot be read and CHG-02 when its base cannot", () => {
    expect(error(applyChanges("/c.yaml", { readFile: files({}) }))).toEqual({ code: "CHG-01", path: [] });
    expect(error(applyChanges("/c.yaml", { readFile: throwing }))).toEqual({ code: "CHG-01", path: [] });
    const change = 'madori_changes: "1.0"\nbase: {path: b.yaml, sha256: "00"}\nchanges: []\n';
    const only = (other: ReadFile): ReadFile => (p) => (p === "/c.yaml" ? encoder.encode(change) : other(p));
    for (const readFile of [only(files({})), only(notBytes), only(throwing), ...otherViews.map(only)]) {
      expect(error(applyChanges("/c.yaml", { readFile }))).toEqual({ code: "CHG-02", path: ["base"] });
    }
  });

  it("returns EVL-03 for a parameter value that is not a string", () => {
    const readFile = files({ "/d.yaml": 'madori: "1.0"\nparams: {a: 1}\n' });
    const params = { a: 5 } as unknown as Record<string, string>;
    expect(error(evaluate("/d.yaml", { readFile, params }))).toEqual({ code: "EVL-03", path: ["params", "a"] });
  });
});

describe("build with a malformed ruleset (S14)", () => {
  it("throws RulesetError, exported by the public API", () => {
    const r = evaluate("/d.yaml", { readFile: files({ "/d.yaml": MINIMAL }) });
    if (!r.ok) throw r.error;
    expect(RulesetError).toBeTypeOf("function");
    for (const ruleset of [{}, { params: {} }]) {
      let thrown: unknown;
      try {
        build(r.doc, { ruleset });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(RulesetError);
    }
  });
});

describe("the public build (S15)", () => {
  it("returns ok with result, or ok with items, and not the model the core builds", () => {
    const r = evaluate("/d.yaml", { readFile: files({ "/d.yaml": MINIMAL }) });
    if (!r.ok) throw r.error;
    expect(Object.keys(build(r.doc))).toEqual(["ok", "result"]);
    expect(Object.keys(build({ ...r.doc, buildings: [] }))).toEqual(["ok", "items"]);
  });
});

// The whole public path on one input: every failure is a result that names a rule code. build throws
// only RulesetError, and the bundled ruleset is valid.
function runAll(op: "evaluate" | "changes", entry: string, readFile: ReadFile): string[] {
  const r = op === "evaluate" ? evaluate(entry, { readFile }) : applyChanges(entry, { readFile });
  if (!r.ok) return [r.error.code];
  return inspect(r.doc);
}

function inspect(doc: DataMap): string[] {
  const codes: string[] = validate(doc).items.map((i) => i.code);
  const b = build(doc);
  if (!b.ok) codes.push(...b.items.map((i) => i.code));
  else codes.push(...b.result.issues.map((i) => i.code));
  return codes;
}

describe("no input escapes without a rule code (S13)", () => {
  const ids = ["evaluate", "changes"].flatMap((kind) =>
    readdirSync(`conformance/fixtures/${kind}`).filter((f) => f.endsWith(".json")).map((f) => `${kind}/${f}`),
  );

  it("runs over every fixture of kind evaluate and changes", () => {
    expect(ids.length).toBe(208);
  });

  it.each(ids)("%s", (id) => {
    const f = parseFixture(id, readFileSync(`conformance/fixtures/${id}`, "utf8"));
    const input = f.input as ValueObject;
    const codes = runAll(f.kind as "evaluate" | "changes", input.entry as string, fileReader(input.files));
    for (const c of codes) expect(CODES).toContain(c);
  });

  const H = 'madori: "1.0"\n';
  const level = (body: string) =>
    `${H}buildings:\n  - id: b\n    unit_types:\n      - id: t\n        levels:\n          - id: l\n${body}`;
  const nestedIncludes = (depth: number) => {
    let s = `${H}components:\n`;
    for (let i = 0; i < depth; i++) s += `  c${i}:\n    include:\n      - {component: c${i + 1}, as: a}\n`;
    return `${s}  c${depth}:\n    nodes: {p: [0, 0]}\n${level("            include:\n              - {component: c0, as: a}\n").slice(H.length)}`;
  };
  const squares = (n: number) => `${H}params:\n  a0: 3\n${Array.from({ length: n }, (_, k) => `  a${k + 1}: =a${k}*a${k}\n`).join("")}`;
  const scaled = (zeros: string) =>
    MINIMAL.replace(/\[(\d+), (\d+)\]/g, (_, a: string, b: string) => `[${a === "0" ? a : a + zeros}, ${b === "0" ? b : b + zeros}]`).replace(
      /(_mm: )(\d+)/g,
      (_, k: string, d: string) => k + d + zeros,
    );

  // The inputs that once threw from the API (plan section 3 and the audit), with the code each gives.
  const adversarial: [string, string, string | undefined][] = [
    ["squaring 25 times", squares(25), "EVL-03"],
    ["a template width of a billion", `${H}site: {x: "{1:0999999999}"}\n`, "EVL-07"],
    ["540,000 padded placeholders", `${H}site: {x: "${"{1:1000}".repeat(540_000)}"}\n`, "EVL-07"],
    ["a 10,000-term sum", `${H}site: {x: "=${Array(10_000).fill("1").join("+")}"}\n`, "EVL-01"],
    ["calls 20,000 deep", `${H}params: {a: "=${"abs(".repeat(20_000)}1${")".repeat(20_000)}"}\n`, "EVL-01"],
    ["parentheses 20,000 deep", `${H}params: {a: "=${"(".repeat(20_000)}1${")".repeat(20_000)}"}\n`, "EVL-01"],
    ["if 1,000 deep", `${H}site: {x: "=${"if(true, ".repeat(1000)}1${", 0)".repeat(1000)}"}\n`, "EVL-01"],
    ["3,000 nested includes", nestedIncludes(3000), "EVL-12"],
    ["a repeat of 20,000 variables", `${H}site: {x: [{repeat: [${Array.from({ length: 20_000 }, (_, i) => `{v${i}: "1..1"}`).join(", ")}], y: 1}]}\n`, undefined],
    ["YAML lists 20,000 deep in ext", `${H}listing: {title: a, ext: ${"[".repeat(20_000)}${"]".repeat(20_000)}}\n`, "EVL-12"],
    ["3,000 nested cases", `${H}site: {x: ${Array.from({ length: 3000 }).reduce<string>((v) => `{cases: [{else: ${v}}]}`, "1")}}\n`, "EVL-12"],
    ["coordinates 10^300 times larger", scaled("0".repeat(300)), "SCH-01"],
    ["coordinates 10^400 times larger", scaled("0".repeat(400)), "SCH-01"],
    ["coordinates 10^7 times larger, with arcs", readFileSync("spec/examples/cottage.yaml", "utf8").replace(/\[(\d+), (\d+)\]/g, (_, a: string, b: string) => `[${a}0000000, ${b}0000000]`), undefined],
  ];

  it.each(adversarial)("%s", (_name, doc, code) => {
    const codes = runAll("evaluate", "/d.yaml", files({ "/d.yaml": doc }));
    for (const c of codes) expect(CODES).toContain(c);
    if (code !== undefined) expect(codes).toContain(code);
  }, 30_000);

  it("rejects a change whose path has more than 64 keys with CHG-01, and takes one of 64", () => {
    const base = MINIMAL;
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    const change = (keys: number) =>
      `madori_changes: "1.0"\nbase: {path: b.yaml, sha256: "${sha(base)}"}\nchanges:\n  - {op: set, target: type_1k/room, path: ${["ext", ...Array.from({ length: keys - 1 }, (_, i) => `k${i}`)].join(".")}, value: 1}\n`;
    const readFile = (keys: number) => files({ "/c.yaml": change(keys), "/b.yaml": base });
    // No schema allows 64 nested keys, so a path of 64 passes this limit and fails validation instead.
    expect(error(applyChanges("/c.yaml", { readFile: readFile(64) }))).toEqual({ code: "CHG-04", path: [] });
    expect(error(applyChanges("/c.yaml", { readFile: readFile(65) }))).toEqual({ code: "CHG-01", path: ["changes", 0] });
    expect(error(applyChanges("/c.yaml", { readFile: readFile(20_000) }))).toEqual({ code: "CHG-01", path: ["changes", 0] });
  });

  it("reports a number too large for doubles as SCH-01 from validate, and build returns it", () => {
    const doc = sourceToData(parseSource(encoder.encode(scaled("0".repeat(400))), []), []) as DataMap;
    expect(validate(doc).items.map((i) => i.code)).toContain("SCH-01");
    const b = build(doc);
    expect(b.ok).toBe(false);
  });

  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const BEYOND = "the number is beyond ±2^53 as a double";

  it("reports such a number as EVL-16 through rules and as CHG-04 through a change document", () => {
    const rules = '\nrules:\n  - {id: r, when: "=true", add: []}\n';
    const r = evaluate("/d.yaml", { readFile: files({ "/d.yaml": scaled("0".repeat(400)) + rules }) });
    expect(error(r)).toEqual({ code: "EVL-16", path: ["rules"] });
    expect(evaluate("/d.yaml", { readFile: files({ "/d.yaml": MINIMAL + rules }) }).ok).toBe(true);
    const change = `madori_changes: "1.0"\nbase: {path: b.yaml, sha256: "${sha(MINIMAL)}"}\nchanges:\n  - {op: set, target: type_1k/win_south, path: offset_mm, value: 1${"0".repeat(400)}}\n`;
    const c = applyChanges("/c.yaml", { readFile: files({ "/c.yaml": change, "/b.yaml": MINIMAL }) });
    expect(error(c)).toEqual({ code: "CHG-04", path: [] });
    expect((c as { error: EvalError }).error.message).toContain(BEYOND);
  });

  // The resolved MINIMAL with one value replaced, given to validate as data.
  const minimal = (edit: (doc: MutableDataMap) => void): DataMap => {
    const doc = sourceToData(parseSource(encoder.encode(MINIMAL), []), []) as MutableDataMap;
    edit(doc);
    return doc;
  };
  const at = (doc: MutableDataMap, ...keys: (string | number)[]): MutableDataMap =>
    keys.reduce<Data>((d, k) => (d as Record<string | number, Data>)[k]!, doc) as MutableDataMap;
  const node = (x: Data) => minimal((doc) => (at(doc, "buildings", 0, "unit_types", 0, "levels", 0, "nodes").b = [x, 0n]));
  const months = (x: Data) => minimal((doc) => (at(doc, "listing", "rent", "deposit").months = x));
  const messages = (doc: DataMap) => validate(doc).items.filter((i) => i.code === "SCH-01").map((i) => i.message);

  it("takes ±2^53 and rejects anything past it, as exact values", () => {
    const edge = 2n ** 53n;
    for (const x of [edge, -edge]) expect(messages(node(x)), String(x)).toEqual([]);
    expect(messages(months(Rational.of(2n * edge - 1n, 2n)))).toEqual([]);
    expect(messages(months(Rational.of(2n * edge + 1n, 2n)))).toEqual([`/listing/rent/deposit/months: ${BEYOND} (a limit of this implementation, not of SPEC)`]);
    for (const x of [edge + 1n, -edge - 1n, Rational.of(2n * edge + 1n, 2n), Rational.of(-(10n ** 400n) - 1n, 2n)]) {
      expect(messages(node(x)), String(x)).toEqual([`/buildings/0/unit_types/0/levels/0/nodes/b/0: ${BEYOND} (a limit of this implementation, not of SPEC)`]);
    }
  });

  it("does not check the numbers in ext", () => {
    const doc = minimal((doc) => {
      at(doc, "listing").ext = { "com.example": { n: 10n ** 400n, r: Rational.of(10n ** 400n + 1n, 2n), deep: [[-(10n ** 400n)]] } };
    });
    expect(validate(doc).items.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("reports a non-integer in an integer field as SCH-01, however close to an integer (S22)", () => {
    const opening = (x: Data) => minimal((doc) => (at(doc, "buildings", 0, "unit_types", 0, "levels", 0, "openings", 0).offset_mm = x));
    const close = [
      Rational.of(4_000_000_000_000_000_001n, 10n ** 19n),
      Rational.of(3_999_999_999_999_999_999n, 10n ** 19n),
      Rational.of(400n * 2n ** 1100n + 1n, 2n ** 1100n),
      Rational.of(1n, 10n ** 400n),
      Rational.of(2n ** 52n * 2n + 1n, 2n),
    ];
    for (const x of close) {
      expect(messages(opening(x)), String(x)).toContain("/buildings/0/unit_types/0/levels/0/openings/0/offset_mm: must be integer");
    }
    const r = evaluate("/d.yaml", { readFile: files({ "/d.yaml": MINIMAL.replace("offset_mm: 400", 'offset_mm: "=400.0000000000000001"') }) });
    if (!r.ok) throw r.error;
    expect(messages(r.doc)).toContain("/buildings/0/unit_types/0/levels/0/openings/0/offset_mm: must be integer");
  });

  it("compares a number through its exact value, so a 1,100-bit rational is not taken for an overflow", () => {
    expect(messages(months(Rational.of(3n * 2n ** 1100n + 1n, 2n ** 1101n)))).toContain("/listing/rent/deposit/months: must be multiple of 0.5");
    expect(messages(months(Rational.of(3n, 2n)))).toEqual([]);
    const area = (x: Data) => minimal((doc) => (doc.site = { id: "s", registered_area_m2: x }));
    expect(messages(area(Rational.of(400n * 2n ** 1100n + 1n, 2n ** 1100n)))).toEqual([]);
    expect(messages(area(Rational.of(-1n, 10n ** 400n)))).toEqual(["/site/registered_area_m2: must be > 0"]);
  });

  // validate gives Ajv a double for each number; that it decides as the exact value would rests on this.
  it("bounds numbers in the schemas only by integers, and asks only for multiples of 0.5", () => {
    const found: string[] = [];
    const pending: unknown[] = [schemas];
    for (let s = pending.pop(); s !== undefined; s = pending.pop()) {
      if (s === null || typeof s !== "object") continue;
      for (const [k, v] of Object.entries(s)) {
        if (["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "const"].includes(k) && typeof v === "number") {
          if (!Number.isInteger(v)) found.push(`${k} ${v}`);
        } else if (k === "multipleOf" && v !== 0.5) found.push(`${k} ${v}`);
        else if (k === "enum" && Array.isArray(v) && v.some((x) => typeof x === "number" && !Number.isInteger(x))) found.push(`${k} ${v}`);
        pending.push(v);
      }
    }
    expect(found).toEqual([]);
  });

  it("reports a document that is too deep, contains itself, or holds a value that is not data as SCH-01 (S25)", () => {
    let deep: Data = 1n;
    for (let i = 0; i < 20_000; i++) deep = [deep];
    const cycle: MutableDataMap = {};
    cycle.self = cycle;
    const json = JSON.parse(JSON.stringify(minimal(() => {}), (_k, v: unknown) => (typeof v === "bigint" ? Number(v) : v))) as DataMap;
    const docs: [string, DataMap, string][] = [
      ["20,000 deep in ext", minimal((doc) => (at(doc, "listing").ext = { deep })), "/listing/ext/deep/0/0"],
      ["a cycle", minimal((doc) => (at(doc, "listing").ext = cycle)), "/listing/ext/self: the document contains itself"],
      ["JSON numbers", json, "/listing/rent/rent_yen: the JavaScript number 58000"],
      ["a function", minimal((doc) => (doc.site = (() => 1) as unknown as Data)), "/site: a function"],
      ["undefined", minimal((doc) => (doc.site = undefined as unknown as Data)), "/site: undefined"],
      ["an integer as a Rational", node(Rational.of(5n)), "/buildings/0/unit_types/0/levels/0/nodes/b/0: the Rational 5"],
      ["a Map", minimal((doc) => (doc.site = new Map() as unknown as Data)), "/site: a Map"],
    ];
    for (const [name, doc, message] of docs) {
      const items = validate(doc).items;
      expect(items.length, name).toBeGreaterThan(0);
      expect(items.every((i) => i.code === "SCH-01"), name).toBe(true);
      expect(items[0]!.message, name).toContain(message);
      const b = build(doc);
      expect(b.ok, name).toBe(false);
    }
  });
});

// Seeded mutations of the examples: repeat an element, nest a value, add digits. Each mutant runs
// through evaluate, validate, and build, and must give only rule codes.
describe("seeded structural mutations (S13)", () => {
  let seed = 20261219;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };

  type Node = unknown;
  const children = (n: Node): [Record<string | number, Node>, string | number][] => {
    if (Array.isArray(n)) return n.map((_, i) => [n as unknown as Record<number, Node>, i]);
    if (n !== null && typeof n === "object") return Object.keys(n).map((k) => [n as Record<string, Node>, k]);
    return [];
  };
  const slots = (root: Node): [Record<string | number, Node>, string | number][] => {
    const out: [Record<string | number, Node>, string | number][] = [];
    const pending = [root];
    for (let n = pending.pop(); n !== undefined; n = pending.pop()) {
      for (const [holder, key] of children(n)) {
        out.push([holder, key]);
        pending.push(holder[key]);
      }
    }
    return out;
  };

  const MUTATIONS: ((v: Node) => Node)[] = [
    (v) => (Array.isArray(v) && v.length > 0 ? [...v, ...Array(1 + random(50)).fill(v[random(v.length)])] : v),
    (v) => Array.from({ length: 1 + random(300) }).reduce<Node>((x) => [x], v),
    (v) => (typeof v === "number" ? Number(`${v}${"9".repeat(1 + random(400))}`) : v),
    (v) => (typeof v === "number" ? `=${v}${"*99999".repeat(1 + random(40))}` : v),
    (v) => (typeof v === "string" ? `=${"(".repeat(random(400))}1${")".repeat(random(400))}` : v),
    (v) => (typeof v === "string" ? `${v}{1:${random(1100)}}`.repeat(1 + random(3)) : v),
    (v) => (v !== null && typeof v === "object" && !Array.isArray(v) ? { cases: [{ else: v }] } : v),
  ];

  const seeds = ["minimal_1k.yaml", "cottage.yaml", "mansion.src.yaml"].map((f) => readFileSync(`spec/examples/${f}`, "utf8"));

  it("gives only rule codes for 60 mutants", () => {
    for (let i = 0; i < 60; i++) {
      const doc = parse(seeds[i % seeds.length]!) as Node;
      const all = slots(doc);
      for (let m = 0; m < 1 + random(3); m++) {
        const [holder, key] = all[random(all.length)]!;
        holder[key] = MUTATIONS[random(MUTATIONS.length)]!(holder[key]);
      }
      const text = stringify(doc, { aliasDuplicateObjects: false });
      const readFile: ReadFile = (p) => {
        if (p === "/d.yaml") return encoder.encode(text);
        return p.startsWith("/libs/") ? new Uint8Array(readFileSync(`spec/examples${p}`)) : undefined;
      };
      const codes = runAll("evaluate", "/d.yaml", readFile);
      for (const c of codes) expect(CODES, `mutant ${i}`).toContain(c);
    }
  }, 60_000);

  // The change document's changes, and in some mutants the base too; the base's SHA-256 is kept matching.
  it("gives only rule codes for 60 mutants of a change document through applyChanges", () => {
    const changesText = readFileSync("spec/examples/apartment_reform.changes.yaml", "utf8");
    const baseText = readFileSync("spec/examples/apartment.yaml", "utf8");
    for (let i = 0; i < 60; i++) {
      const changes = parse(changesText) as { changes: Node; base: { sha256: string } };
      const base = parse(baseText) as Node;
      const targets = [changes.changes, ...(i % 3 === 0 ? [base] : [])];
      for (let m = 0; m < 1 + random(3); m++) {
        const all = slots(targets[random(targets.length)]);
        const [holder, key] = all[random(all.length)]!;
        holder[key] = MUTATIONS[random(MUTATIONS.length)]!(holder[key]);
      }
      const baseOut = stringify(base, { aliasDuplicateObjects: false });
      changes.base.sha256 = createHash("sha256").update(baseOut).digest("hex");
      const readFile = files({ "/c.yaml": stringify(changes, { aliasDuplicateObjects: false }), "/apartment.yaml": baseOut });
      const codes = runAll("changes", "/c.yaml", readFile);
      for (const c of codes) expect(CODES, `mutant ${i}`).toContain(c);
    }
  }, 60_000);
});
