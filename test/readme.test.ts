import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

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
      "G-MD-ENGLISH",
      "G-MD-MODEL-FRESH",
      "G-MD-TYPES",
    ]) {
      expect(gates).toContain(`\`${id}\``);
    }
    expect(prose).toContain("a commit message must contain no Han, Hiragana, or Katakana");
  });
});
