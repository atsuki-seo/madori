import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { LIMITS } from "../src/core/expr/limits.ts";

const ROOT = resolve(".");
const README = readFileSync(join(ROOT, "README.md"), "utf8");

interface Block {
  lang: string;
  body: string;
}

const blocks: Block[] = [...README.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((m) => ({ lang: m[1]!, body: m[2]! }));

const commandLines = (b: Block) =>
  b.body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));

const NOT_RUN: { pattern: RegExp; why: string }[] = [
  { pattern: /^npm ci$/, why: "the test already runs in an installed checkout" },
  { pattern: /^npm test$/, why: "it runs this test again" },
  { pattern: /^npm run gates$/, why: "it runs every goal, this test included" },
  { pattern: /^python3 -m venv \.venv$/, why: "G-MD-FIXTURES-FRESH runs the regeneration" },
  { pattern: /^\.venv\/bin\/pip install -r conformance\/requirements\.txt$/, why: "G-MD-FIXTURES-FRESH runs the regeneration" },
  { pattern: /^\.venv\/bin\/python3 conformance\/export\.py$/, why: "G-MD-FIXTURES-FRESH runs it" },
  { pattern: /^\.venv\/bin\/python3 conformance\/export_model\.py$/, why: "G-MD-MODEL-FRESH runs it" },
  { pattern: /^npm run conformance -- --json --require$/, why: "G-MD-CONFORMANCE runs it" },
];

function indexValues(): string[] {
  const index = readFileSync(join(ROOT, "src/core/index.ts"), "utf8");
  return [
    ...[...index.matchAll(/^export (?:function|class|const) (\w+)/gm)].map((m) => m[1]!),
    ...[...index.matchAll(/^export \{([^}]*)\} from/gm)].flatMap((m) =>
      m[1]!.split(",").map((x) => x.trim()).filter((x) => x !== "" && !x.startsWith("type ")),
    ),
  ];
}

function cut(text: string, from: string, to?: string): string {
  const start = text.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  if (to === undefined) return text.slice(start);
  const end = text.indexOf(to, start + from.length);
  expect(end, to).toBeGreaterThan(-1);
  return text.slice(start, end);
}

function tracked(...pathspecs: string[]): { path: string; text: string }[] {
  const r = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...pathspecs], {
    cwd: ROOT,
    encoding: "utf8",
  });
  expect(r.status, r.stderr).toBe(0);
  // `.venv/` in .gitignore does not ignore a .venv that is a symlink, so --others lists it.
  const paths = new Set(r.stdout.split("\0").filter((p) => p !== ""));
  const files = [...paths].filter((p) => existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isFile());
  return files.map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}

const skipped = (line: string) => NOT_RUN.some((s) => s.pattern.test(line));

const shBlocks = blocks.filter((b) => b.lang === "sh");
const runLines = shBlocks.flatMap(commandLines).filter((l) => !skipped(l));

// The README's commands write outputs next to their inputs, so `spec/examples/` is copied and the rest is linked.
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "madori-readme-"));
  for (const name of readdirSync(ROOT)) {
    if (name === ".git" || name === "spec") continue;
    symlinkSync(join(ROOT, name), join(work, name));
  }
  mkdirSync(join(work, "spec"));
  for (const name of readdirSync(join(ROOT, "spec"))) {
    if (name === "examples") cpSync(join(ROOT, "spec", name), join(work, "spec", name), { recursive: true });
    else symlinkSync(join(ROOT, "spec", name), join(work, "spec", name));
  }
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("README command examples", () => {
  it("names a reason for every command it does not run, and each such command is in the README", () => {
    const lines = shBlocks.flatMap(commandLines);
    for (const s of NOT_RUN) expect(lines.some((l) => s.pattern.test(l)), s.pattern.source).toBe(true);
  });

  it("runs the four CLI usages and the API example", () => {
    const has = (re: RegExp) => runLines.some((l) => re.test(l));
    expect(has(/^npx madori evaluate (?!--changes)\S+.* --param \w+=/)).toBe(true);
    expect(has(/^npx madori evaluate --changes \S+/)).toBe(true);
    expect(has(/^npx madori validate \S+/)).toBe(true);
    expect(has(/^npx madori build \S+/)).toBe(true);
    expect(has(/^npx tsx example\.ts$/)).toBe(true);
  });

  it("leaves the conformance comparison to G-MD-CONFORMANCE, which runs the same script", () => {
    const line = "npm run conformance -- --json --require";
    expect(NOT_RUN.filter((s) => s.pattern.test(line)).map((s) => s.why)).toEqual(["G-MD-CONFORMANCE runs it"]);
    expect(runLines).not.toContain(line);
    const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> })
      .scripts;
    expect(scripts.conformance).toBe("tsx scripts/conformance.ts");
  });

  it("every code block succeeds, in README order, from the repository root", { timeout: 300_000 }, () => {
    const ts = blocks.filter((b) => b.lang === "ts");
    expect(ts).toHaveLength(1);
    expect(README).toContain("Save this file as `example.ts`");
    writeFileSync(join(work, "example.ts"), ts[0]!.body);

    for (const block of shBlocks) {
      const lines = commandLines(block).filter((l) => !skipped(l));
      if (lines.length === 0) continue;
      const r = spawnSync("bash", ["-euo", "pipefail", "-c", lines.join("\n")], {
        cwd: work,
        encoding: "utf8",
        // A command that does not resolve to this repository's bin must fail, not install a package from the registry.
        env: { ...process.env, npm_config_yes: "false", npm_config_offline: "true", npm_config_update_notifier: "false" },
      });
      expect(r.status, `${lines.join("\n")}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`).toBe(0);
    }
  });
});

describe("README contents", () => {
  it.each(["evaluate", "applyChanges", "validate", "build"])("documents the API function %s", (name) => {
    expect(README).toContain(`\`${name}(`);
  });

  it("lists every value src/core/index.ts exports (S15)", () => {
    const values = indexValues();
    expect(values.sort()).toEqual(["EvalError", "RulesetError", "applyChanges", "build", "evaluate", "validate"]);
    const api = cut(README, "## Library API", "## Limits of this implementation");
    for (const v of values) expect(api).toContain(`\`${v}`);
  });

  it("says that build throws RulesetError for a malformed ruleset (S14)", () => {
    expect(README).toContain("A `ruleset` that is malformed makes `build` throw a `RulesetError`");
  });

  // The codes are the plan's decisions (D3, D4) and the audit's; the values come from the code.
  it("lists each limit with the value in src/core/expr/limits.ts and its code (S6)", () => {
    const codes: Record<keyof typeof LIMITS, string> = {
      elements: "`EVL-06`",
      expressionDepth: "`EVL-01`",
      numberBits: "`EVL-03`",
      decimalExponent: "`EVL-12`",
      templateWidth: "`EVL-07`",
      templateLength: "`EVL-07`",
      includeDepth: "`EVL-12`",
      yamlDepth: "`EVL-12`",
      changePathKeys: "`CHG-01`",
      numberMagnitude: "`SCH-01`",
      arcPoints: "none",
    };
    const rows = README.split("\n").filter((l) => /^\| .*\(`\w+`/.test(l));
    expect(rows).toHaveLength(Object.keys(LIMITS).length);
    for (const [key, value] of Object.entries(LIMITS)) {
      const row = rows.find((l) => l.includes(`(\`${key}\``));
      expect(row, key).toBeDefined();
      const [, , shown, code] = row!.split("|").map((c) => c.trim());
      expect([Number(shown!.replaceAll(",", "")), code], key).toEqual([value, codes[key as keyof typeof LIMITS]]);
    }
  });

  it("says that numbers are read exactly from their text, and how the exponent limit counts (exact-literals S10)", () => {
    expect(README).toContain("Every YAML file and `--param` value is read with its numbers exact: each number is the rational its text denotes");
    expect(README).toContain("The exponent limit counts the exponent as written, so `0.001e4002` is past it");
    expect(README).toContain("A change document reports it as `CHG-01` and its base as `CHG-04`.");
  });

  it("says that flat chains count toward the expression depth, and how the magnitude limit shows (S27)", () => {
    expect(README).toContain("a chain such as `a + b + c` counting one per operator (`expressionDepth`)");
    expect(README).toContain("Through rules it shows as `EVL-16`, and through a change document as `CHG-04`");
    expect(README).toContain("each entry of its body's `include`");
    expect(README).toContain("so that `validate` and `build` can read back what they write");
  });

  it("documents readFile and the browser", () => {
    expect(README).toContain("`readFile(path)`");
    expect(README).toMatch(/runs in a browser/);
  });

  it.each([
    "madori evaluate <src> [out] [--param name=value ...]",
    "madori evaluate --changes <changes> [out]",
    "madori validate <doc> [<doc> ...]",
    "madori build <doc> [out]",
  ])("documents the CLI usage %s", (usage) => {
    expect(README).toContain(usage);
  });

  it("documents how the CLI reads its arguments (S11)", () => {
    expect(README).toContain("Options come after the command.");
    expect(README).toContain("write a path that starts with `-` as `./-name`");
    expect(README).toContain("`--help` or `-h` anywhere on the command line prints the usage and exits 0");
    expect(README).toContain("Give `--param` once for each parameter; the same name twice is an error.");
    expect(README).toContain("`--changes` comes right after `evaluate`, and it takes no `--param`.");
    expect(README).toContain("an output path that cannot be written");
    expect(README).toContain("A lone `-` is not standard input or standard output, and `--` does not end the options");
    expect(README).toContain("the name runs up to the first `=`, and the rest is the value");
    expect(README).toContain("The output path cannot be an input of the command");
    expect(README).toContain("An error in a document prints its rule code");
    expect(README).toContain("Wrong arguments and an output path that cannot be written print a message without a rule code");
    expect(README).toContain("leaves no new directory");
  });

  it("documents the default output paths and the exit codes", () => {
    expect(README).toContain("`<dir>/build/<name>.resolved.yaml`");
    expect(README).toContain("`<dir>/build/<name>.build.yaml`");
    expect(README).toContain("already inside a directory named `build`");
    expect(README).toContain("writes no output file");
    expect(README).toMatch(/^### Exit codes$/m);
  });

  it("documents fixture regeneration, the goals, divergences, and the version", () => {
    for (const s of [
      "conformance/requirements.txt",
      "conformance/export.py",
      "conformance/export_model.py",
      "npm run gates",
      "conformance/divergences.yaml",
      "madori-spec-1.0.zip",
    ]) {
      expect(README).toContain(s);
    }
    const version = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
    expect(README).toContain(`The version is ${version}.`);
    const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as { version: string; packages: Record<string, { version?: string }> };
    expect([lock.version, lock.packages[""]?.version]).toEqual([version, version]);
  });

  it("leaves the fields of a divergence entry and the report to conformance/FORMAT.md (docs-agree S1)", () => {
    const heading = "### Reading `conformance/divergences.yaml`";
    const section = cut(README, heading, "## Version");
    expect(section).toContain('`conformance/FORMAT.md`, "Divergences", describes the fields of an entry');
    expect(README).toContain('`conformance/FORMAT.md`, "Report", describes what it prints and what `--require` does.');
    const yaml = readFileSync(join(ROOT, "conformance/divergences.yaml"), "utf8");
    const lines = yaml.split("\n");
    const comments = lines.filter((l) => l.startsWith("#"));
    const header = lines.slice(0, lines.findIndex((l) => !l.startsWith("#")));
    // scripts/test-gates.sh runs this test on a copy whose divergences.yaml is a bare `[]`.
    if (yaml.trim() !== "[]") expect(header.join("\n")).toContain('conformance/FORMAT.md, "Divergences"');

    const source = readFileSync(join(ROOT, "scripts/lib/fixtures.ts"), "utf8");
    const strings = (name: string) =>
      [...new RegExp(`^(?:export )?const ${name} = \\[([^\\]]*)\\] as const;$`, "m").exec(source)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const fields = strings("REQUIRED_FIELDS");
    const types = strings("DIVERGENCE_TYPES");
    expect(fields.length * types.length, "REQUIRED_FIELDS and DIVERGENCE_TYPES read").toBeGreaterThan(0);

    const format = readFileSync(join(ROOT, "conformance/FORMAT.md"), "utf8");
    const owner = cut(format, "## Divergences");
    const table = [...owner.matchAll(/^\| `(\w+)` \| (.*) \|$/gm)];
    expect(table.map((m) => m[1])).toEqual(fields);
    expect([...table.find((m) => m[1] === "type")![2]!.matchAll(/`([\w-]+)`/g)].map((m) => m[1])).toEqual(types);

    expect(README).not.toMatch(/^\| `\w+` \|/m);
    const named = new Set(section.slice(heading.length).match(new RegExp(`\\b(${fields.join("|")})\\b`, "gi")));
    expect(named.size, `field names in README's divergences section: ${[...named].join(", ")}`).toBeLessThan(3);
    for (const field of fields) {
      expect(README, field).not.toContain(`\`${field}\``);
      expect(README, field).not.toMatch(new RegExp(`^\\W*${field}:`, "m"));
      for (const line of comments) expect(line, field).not.toMatch(new RegExp(`\\b${field}:`));
    }
    for (const type of types) {
      expect(README, type).not.toContain(type);
      expect(comments.join("\n"), type).not.toContain(type);
    }
  });

  it("is the only file that gives the regeneration commands, and only requirements.txt pins a Python package (docs-agree S2)", () => {
    for (const path of ["conformance/FORMAT.md", "src/core/generated/README.md"]) {
      const text = readFileSync(join(ROOT, path), "utf8");
      expect(text, path).toContain('`README.md`');
      expect(text, path).toContain('"Regenerate the fixtures"');
      expect(text, path).not.toMatch(/pip install|\.venv\/bin\/python3|python3 -m venv/);
    }
    expect(README).toMatch(/^### Regenerate the fixtures$/m);
    const commands = tracked("*.md", ":!README.md", ":!plans", ":!spec").filter((f) =>
      /pip install|-m venv|python3 conformance\/export/.test(f.text),
    );
    expect(commands.map((f) => f.path)).toEqual([]);
    const pins = tracked(".", ":!conformance/requirements.txt", ":!plans", ":!spec").filter((f) =>
      /(pyyaml|shapely|mpmath|jsonschema|numpy|referencing|attrs|rpds-py)[=<>~]=|\bpip install [a-z]/i.test(f.text),
    );
    expect(pins.map((f) => f.path)).toEqual([]);
  });

  it("leaves the adapter contract to conformance/FORMAT.md (docs-agree S3)", () => {
    const fixtures = readFileSync(join(ROOT, "scripts/lib/fixtures.ts"), "utf8");
    const pointers = {
      "scripts/adapters/README.md": readFileSync(join(ROOT, "scripts/adapters/README.md"), "utf8"),
      "scripts/lib/fixtures.ts": cut(fixtures, "", "\nimport "),
    };
    for (const [path, text] of Object.entries(pointers)) {
      expect(text, path).toMatch(/conformance\/FORMAT\.md`?, "Adapters"/);
      expect(text, path).not.toMatch(/\{\s*"?ok"?:|"?kind"?:\s*"?(eval|rejected)|default-export/);
    }
    const format = readFileSync(join(ROOT, "conformance/FORMAT.md"), "utf8");
    expect(cut(format, "## Adapters", "## Report")).toContain('`{"error": {"kind": "rejected"}}`');
  });

  it("does not have FORMAT.md call itself the only description (docs-agree S4)", () => {
    expect(readFileSync(join(ROOT, "conformance/FORMAT.md"), "utf8")).not.toMatch(/\b(only|sole) (description|place)\b/i);
  });

  it("states no count of fixtures, tests, or divergences (docs-agree S5)", () => {
    const counts = README.match(/\b\d+(?:,\d{3})*(?:\s+[A-Za-z-]+){0,3}\s+(fixture|test|divergence|entr(?:y|ies)|case)s?\b/gi);
    expect(counts).toBeNull();
  });

  it("states each other count as the repository has it (docs-agree S5)", () => {
    const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
    const after = (start: string) => cut(README, start).slice(start.length).split("\n\n")[0]!;
    const parts = /^It has (\w+) parts:\n\n((?:- .*\n)+)/m.exec(README)!;
    expect(parts[1]).toBe(WORDS[parts[2]!.trimEnd().split("\n").length]);

    const rules = parse(readFileSync(join(ROOT, "spec/definitions/rules.yaml"), "utf8")) as { code: string }[];
    expect(rules.every((r) => typeof r.code === "string")).toBe(true);
    expect(README).toContain(`Together they report all ${rules.length} rule codes in \`spec/definitions/rules.yaml\`.`);

    const main = readFileSync(join(ROOT, "src/cli/main.ts"), "utf8");
    const usages = cut(main, "const USAGE", "`;").split("\n").filter((l) => l.startsWith("  madori "));
    expect(README).toContain(`It has ${WORDS[usages.length]} usages:`);

    const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps: { uses?: string; with?: Record<string, string> }[] }>;
    };
    expect(README).toContain(`in ${WORDS[Object.keys(ci.jobs).length]} jobs that run in parallel`);
    const pin = (action: string, key: string) => ci.jobs.gates!.steps.find((s) => s.uses?.startsWith(action))!.with![key]!;
    const engines = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { engines: { node: string } }).engines.node;
    expect(engines).toBe(`>=${pin("actions/setup-node@", "node-version").split(".")[0]}`);
    expect(README).toContain(`- Node.js ${engines.slice(2)} or later, with npm.`);
    expect(README).toContain(`- Python ${pin("actions/setup-python@", "python-version").split(".").slice(0, 2).join(".")}, for`);

    const layers = readFileSync(join(ROOT, "scripts/check-layers.ts"), "utf8");
    const ranks = new Map([...layers.matchAll(/^ {2}\["(\w+)", (\d+)\],$/gm)].map((m) => [`\`${m[1]}\``, Number(m[2])]));
    ranks.set("`src/core/index.ts`", Number(/^const ROOT_RANK = (\d+);$/m.exec(layers)![1]));
    ranks.set("`src/cli`", Number(/^const CLI_RANK = (\d+);$/m.exec(layers)![1]));
    const listed = new Map<string, number>();
    for (const item of after("of the same or a higher rank (").split(")")[0]!.split(", ")) {
      const m = /^(.+) (\d+)$/.exec(item)!;
      for (const name of m[1]!.split(" and ")) listed.set(name, Number(m[2]));
    }
    expect(listed).toEqual(ranks);

    expect(README).toContain(`The magnitude limit is 2^${Math.log2(LIMITS.numberMagnitude)},`);
    const tolMm = Number(/^const ARC_TOL_MM = ([\d.]+);$/m.exec(readFileSync(join(ROOT, "src/core/geom/arc.ts"), "utf8"))![1]);
    expect(README).toContain(`to stay within the ${tolMm} mm of SPEC 8.2`);
    // edgePoints in src/core/geom/arc.ts takes steps of 2 acos(1 - tol / r), so a half circle needs
    // arcPoints of them from this radius on.
    const radiusM = tolMm / (1 - Math.cos(Math.PI / 2 / LIMITS.arcPoints)) / 1000;
    expect(README).toContain(`once its radius passes about ${Math.round(radiusM / 100) * 100} m.`);
  });

  it("documents that CI runs on main and pull requests in two jobs", () => {
    expect(README).toContain("runs on pushes to `main` and on pull requests, in two jobs that run in parallel");
    expect(README).toContain("`fixtures` runs `bash scripts/gates.sh G-MD-FIXTURES-FRESH`");
    expect(README).toContain("`gates` runs `bash scripts/gates.sh --except G-MD-FIXTURES-FRESH`");
    expect(README).toContain("name them after `--except`");
    const ci = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps: { uses?: string; with?: Record<string, string> }[] }>;
    };
    const pin = (action: string, key: string) =>
      new Set(Object.values(ci.jobs).flatMap((j) => j.steps.filter((s) => s.uses?.startsWith(action)).map((s) => s.with?.[key])));
    const node = [...pin("actions/setup-node@", "node-version")];
    const python = [...pin("actions/setup-python@", "python-version")];
    expect([node.length, python.length]).toEqual([1, 1]);
    expect(README).toContain(`It pins Node ${node[0]} and Python ${python[0]}`);
  });

  it("runs the conformance script from no test file but this one", () => {
    const r = spawnSync("git", ["grep", "-l", "--untracked", "-E", "conformance\\.ts|npm run conformance", "--", "test"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(r.stdout.trim().split("\n")).toEqual(["test/readme.test.ts"]);
  });

  it("leaves no tracked file outside plans/ naming the removed README gate", () => {
    const r = spawnSync("git", ["grep", "-n", "--untracked", "G-MD-" + "README", "--", ":!plans"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(r.status, r.stdout + r.stderr).toBe(1);
  });

  it("documents the commit hooks in prose, outside the code blocks", () => {
    const prose = README.replace(/^```\w*\n[\s\S]*?^```$/gm, "");
    expect(prose).toContain("`npm ci` also installs the git hooks in `.githooks/`");
    const gates = prose.split("\n").find((l) => l.startsWith("The pre-commit hook"));
    for (const id of [
      "G-MD-SPEC-UNCHANGED",
      "G-MD-EXACT",
      "G-MD-LAYER",
      "G-MD-IMPORT-ORDER",
      "G-MD-ENGLISH",
      "G-MD-MODEL-FRESH",
      "G-MD-TYPES",
    ]) {
      expect(gates).toContain(`\`${id}\``);
    }
    expect(prose).toContain("a commit message must contain no Han, Hiragana, or Katakana");
  });
});
