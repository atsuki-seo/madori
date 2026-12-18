import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { fileReader } from "../scripts/adapters/evaluate.ts";
import { parseFixture, type ValueObject } from "../scripts/lib/fixtures.ts";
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

  it("returns EVL-09 when the entry is missing, is not bytes, or readFile throws", () => {
    for (const readFile of [files({}), notBytes, throwing]) {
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
    for (const readFile of [only(files({})), only(notBytes), only(throwing)]) {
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

// The whole public path on one input: every failure is a result that names a rule code. build throws
// only RulesetError, and the bundled ruleset is valid.
function runAll(op: "evaluate" | "changes", entry: string, readFile: ReadFile): string[] {
  const r = op === "evaluate" ? evaluate(entry, { readFile }) : applyChanges(entry, { readFile });
  if (!r.ok) return [r.error.code];
  return inspect(r.doc);
}

function inspect(doc: DataMap): string[] {
  const codes = validate(doc).items.map((i) => i.code);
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
    expect(ids.length).toBe(165);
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
});
