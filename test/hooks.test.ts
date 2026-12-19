import { spawnSync } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(".");
const COMMIT_GATES = [
  "G-MD-SPEC-UNCHANGED",
  "G-MD-EXACT",
  "G-MD-LAYER",
  "G-MD-IMPORT-ORDER",
  "G-MD-ENGLISH",
  "G-MD-MODEL-FRESH",
  "G-MD-TYPES",
];
const JA = "\u65e5\u672c\u8a9e\u306e\u30e1\u30c3\u30bb\u30fc\u30b8";
const SCISSORS = "------------------------ >8 ------------------------";
const SLOW = { timeout: 300_000 };

interface Result {
  status: number | null;
  out: string;
}

let tmp: string;
let copy: string;
let env: Record<string, string>;
let base: string;
let rootBefore: string;
let installed: { before: Result; prepare: Result };

type Env = Record<string, string | undefined>;

// spawnSync leaves out a variable whose value is undefined, so extra can also remove one from env.
function run(cwd: string, cmd: string, args: string[], extra: Env = {}): Result {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: "utf8" });
  if (r.error) throw r.error;
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function ok(cwd: string, cmd: string, args: string[], extra: Env = {}): string {
  const r = run(cwd, cmd, args, extra);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}\n${r.out}`);
  return r.out.trim();
}

const git = (args: string[], cwd = copy, extra: Env = {}) => run(cwd, "git", args, extra);
const gitOk = (args: string[], cwd = copy) => ok(cwd, "git", args);
const commitWithoutHooks = (message: string, cwd = copy) =>
  gitOk(["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", message], cwd);
const head = (cwd = copy) => gitOk(["rev-parse", "HEAD"], cwd);

function rootState(): string {
  return [
    ok(ROOT, "git", ["config", "--local", "--list"]),
    ok(ROOT, "git", ["status", "--porcelain", "--ignored"]),
  ].join("\n--\n");
}

function linkDependencies(dir: string) {
  symlinkSync(realpathSync(join(ROOT, "node_modules")), join(dir, "node_modules"));
  symlinkSync(realpathSync(join(ROOT, ".venv")), join(dir, ".venv"));
}

function restore() {
  gitOk(["reset", "-q", "--hard", base]);
  gitOk(["clean", "-fdq"]);
}

const AREA = "src/core/num/area.ts";
const addFloat = () => appendFileSync(join(copy, AREA), "export const inexact = Math.PI;\n");

function gitDirState(): string {
  const dir = join(copy, ".git");
  const alternates = join(dir, "objects/info/alternates");
  return [
    readFileSync(join(dir, "HEAD"), "utf8"),
    head(),
    readFileSync(join(dir, "config"), "utf8"),
    ...readdirSync(join(dir, "info")).map((f) => `${f}: ${readFileSync(join(dir, "info", f), "utf8")}`),
    existsSync(alternates) ? readFileSync(alternates, "utf8") : "no alternates",
  ].join("\n--\n");
}

function stageNote(cwd = copy) {
  writeFileSync(join(cwd, "note.txt"), "A clean change.\n");
  gitOk(["add", "note.txt"], cwd);
}

const gateLines = (out: string) => out.split("\n").filter((l) => l.startsWith("== ")).map((l) => l.slice(3));

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "madori-hooks-")));
  copy = join(tmp, "repo");
  env = { HOME: join(tmp, "home") };
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(GIT_|npm_)/i.test(k) && k !== "EMAIL" && k !== "HOME") env[k] = v;
  }
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: tmp,
    GIT_AUTHOR_NAME: "hooks-test",
    GIT_AUTHOR_EMAIL: "hooks-test@invalid",
    GIT_COMMITTER_NAME: "hooks-test",
    GIT_COMMITTER_EMAIL: "hooks-test@invalid",
    // A download would fail fast here instead of reaching the registry.
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_fetch_retries: "0",
    npm_config_update_notifier: "false",
  });
  mkdirSync(env.HOME!);
  rootBefore = rootState();

  gitOk(["clone", "-q", "--no-checkout", ROOT, copy], tmp);
  gitOk(["reset", "-q"]);
  ok(tmp, "bash", [
    "-c",
    `set -o pipefail
git -C "$1" ls-files -z --cached --others --exclude-standard |
  while IFS= read -r -d '' f; do
    case $f in node_modules | .venv) continue ;; esac
    [ -e "$1/$f" ] || [ -L "$1/$f" ] && printf '%s\\0' "$f"
  done |
  tar -C "$1" --null -T - -cf - | tar -C "$2" -xf -`,
    "_",
    ROOT,
    copy,
  ]);
  appendFileSync(join(copy, ".git", "info", "exclude"), "/node_modules\n/.venv\n");
  linkDependencies(copy);
  gitOk(["add", "-A"]);
  gitOk(["-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "base"]);
  base = head();

  installed = {
    before: git(["config", "--get", "core.hooksPath"]),
    prepare: run(copy, "npm", ["run", "prepare", "--offline"]),
  };
}, SLOW.timeout);

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("installing the hooks", () => {
  it("npm run prepare sets core.hooksPath and commit.cleanup in the clone", () => {
    expect(installed.before.status, installed.before.out).toBe(1);
    expect(installed.prepare.status, installed.prepare.out).toBe(0);
    expect(gitOk(["config", "--get", "core.hooksPath"])).toBe(".githooks");
    expect(gitOk(["config", "--get", "commit.cleanup"])).toBe("strip");
  });

  it("does nothing outside a git work tree", () => {
    const plain = join(tmp, "plain");
    mkdirSync(join(plain, "scripts"), { recursive: true });
    copyFileSync(join(ROOT, "scripts/install-hooks.sh"), join(plain, "scripts/install-hooks.sh"));
    const r = run(tmp, "bash", [join(plain, "scripts/install-hooks.sh")]);
    expect(r.status, r.out).toBe(0);
    expect(readdirSync(plain, { recursive: true }).sort()).toEqual(["scripts", join("scripts", "install-hooks.sh")]);
  });

  it("does not write the config of another repository that holds the package", () => {
    const outer = join(tmp, "outer");
    gitOk(["init", "-q", outer], tmp);
    mkdirSync(join(outer, "pkg", "scripts"), { recursive: true });
    copyFileSync(join(ROOT, "scripts/install-hooks.sh"), join(outer, "pkg/scripts/install-hooks.sh"));
    const before = gitOk(["config", "--local", "--list"], outer);
    const r = run(outer, "bash", ["pkg/scripts/install-hooks.sh"]);
    expect(r.status, r.out).toBe(0);
    expect(gitOk(["config", "--local", "--list"], outer)).toBe(before);
  });

  it("tracks the three hooks as executable files", () => {
    const hooks = ["commit-msg", "pre-commit", "pre-merge-commit"];
    const listed = ok(ROOT, "git", ["ls-files", "-s", "--", ".githooks"])
      .split("\n")
      .map((l) => `${l.split(" ")[0]} ${l.split("\t")[1]}`);
    expect(listed).toEqual(hooks.map((h) => `100755 .githooks/${h}`));
    for (const h of hooks) expect(() => accessSync(join(copy, ".githooks", h), constants.X_OK)).not.toThrow();
  });
});

describe("pre-commit", () => {
  it("runs the seven commit-time gates and lets a clean change through", SLOW, () => {
    restore();
    stageNote();
    const r = git(["commit", "-m", "Add a note"]);
    expect(r.status, r.out).toBe(0);
    expect(gateLines(r.out)).toEqual(COMMIT_GATES);
    expect(r.out).toContain("All gates passed.");
    expect(head()).not.toBe(base);
  });

  it("refuses a banned token under src/core/num and names the gate", SLOW, () => {
    restore();
    addFloat();
    gitOk(["add", AREA]);
    const r = git(["commit", "-m", "Use a float"]);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain("FAIL G-MD-EXACT");
    expect(head()).toBe(base);
  });

  it("checks the staged files, not the working tree", SLOW, () => {
    restore();
    const file = join(copy, "src/core/num/area.ts");
    const original = readFileSync(file, "utf8");
    writeFileSync(file, `${original}export const inexact = Math.PI;\n`);
    gitOk(["add", "src/core/num/area.ts"]);
    writeFileSync(file, original);
    expect(git(["diff", "--quiet", "--", "src/core/num/area.ts"]).status).toBe(1);
    const staged = git(["commit", "-m", "Use a float"]);
    expect(staged.status, staged.out).not.toBe(0);
    expect(staged.out).toContain("FAIL G-MD-EXACT");
    expect(head()).toBe(base);

    gitOk(["reset", "-q"]);
    writeFileSync(file, `${original}export const inexact = Math.PI;\n`);
    stageNote();
    const unstaged = git(["commit", "-m", "Add a note"]);
    expect(unstaged.status, unstaged.out).toBe(0);
    expect(unstaged.out).toContain("PASS G-MD-EXACT");
  });

  it("accepts a staged, correctly regenerated src/core/generated", SLOW, () => {
    restore();
    appendFileSync(join(copy, "src/core/generated/model.json"), " ");
    gitOk(["add", "src/core/generated/model.json"]);
    commitWithoutHooks("Make the generated model stale");
    ok(copy, ".venv/bin/python3", ["conformance/export_model.py"]);
    gitOk(["add", "src/core/generated"]);
    expect(git(["diff", "--cached", "--quiet"]).status).toBe(1);
    const r = git(["commit", "-m", "Regenerate the model"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("PASS G-MD-MODEL-FRESH");
  });

  it("finds Japanese text under LC_ALL=C", SLOW, () => {
    restore();
    writeFileSync(join(copy, "note.md"), `${JA}\n`);
    gitOk(["add", "note.md"]);
    const r = git(["commit", "-m", "Add a note"], copy, { LC_ALL: "C" });
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain(`note.md:1:${JA}`);
    expect(r.out).toContain("FAIL G-MD-ENGLISH");
    expect(head()).toBe(base);
  });

  it("runs the same gates on a merge commit", SLOW, () => {
    restore();
    gitOk(["switch", "-q", "-c", "side", base]);
    addFloat();
    gitOk(["add", AREA]);
    commitWithoutHooks("Use a float");
    gitOk(["checkout", "-q", "-"]);
    const r = git(["merge", "--no-ff", "--no-edit", "side"]);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain("FAIL G-MD-EXACT");
    expect(head()).toBe(base);
    gitOk(["merge", "--abort"]);
    gitOk(["branch", "-q", "-D", "side"]);
  });

  it("fails at G-MD-TYPES without node_modules, naming it, and downloads nothing", SLOW, () => {
    restore();
    rmSync(join(copy, "node_modules"));
    try {
      stageNote();
      const r = git(["commit", "-m", "Add a note"]);
      expect(r.status, r.out).not.toBe(0);
      expect(r.out).toContain("FAIL G-MD-TYPES");
      expect(r.out).toContain("node_modules/.bin/tsc is missing: run npm ci");
      expect(head()).toBe(base);
    } finally {
      symlinkSync(realpathSync(join(ROOT, "node_modules")), join(copy, "node_modules"));
    }
  });

  it("checks the index git hands the hook for commit -a and commit -- <path>", SLOW, () => {
    for (const args of [
      ["commit", "-a", "-m", "Use a float"],
      ["commit", "-m", "Use a float", "--", AREA],
    ]) {
      restore();
      addFloat();
      const r = git(args);
      expect(r.status, `${args.join(" ")}\n${r.out}`).not.toBe(0);
      expect(r.out).toContain("FAIL G-MD-EXACT");
      expect(head()).toBe(base);
    }
  });

  it("refuses the commit and leaves the repository unchanged when TMPDIR does not exist", SLOW, () => {
    restore();
    stageNote();
    const before = gitDirState();
    const r = git(["commit", "-m", "Add a note"], copy, { TMPDIR: join(tmp, "no-such-dir") });
    expect(r.status, r.out).not.toBe(0);
    expect(gitDirState()).toBe(before);
  });

  it("never writes the index file git hands it", SLOW, () => {
    restore();
    stageNote();
    const index = join(tmp, "index-copy");
    copyFileSync(join(copy, ".git", "index"), index);
    const before = readFileSync(index);
    const r = run(copy, ".githooks/pre-commit", [], { GIT_INDEX_FILE: index });
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(index).equals(before)).toBe(true);
  });

  it("removes its temporary directory after a passing and a failing commit", SLOW, () => {
    const dir = join(tmp, "tmpdir");
    mkdirSync(dir);
    // Node keeps the compile cache tsc asks for under TMPDIR unless told not to.
    const extra = { TMPDIR: dir, NODE_DISABLE_COMPILE_CACHE: "1" };
    restore();
    stageNote();
    const passing = git(["commit", "-m", "Add a note"], copy, extra);
    expect(passing.status, passing.out).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
    restore();
    addFloat();
    gitOk(["add", AREA]);
    const failing = git(["commit", "-m", "Use a float"], copy, extra);
    expect(failing.status, failing.out).not.toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("runs the gates in a throwaway repository whose git status is clean", SLOW, () => {
    restore();
    const out = join(tmp, "throwaway-status");
    writeFileSync(
      join(copy, "scripts/gates.sh"),
      'git status --porcelain --untracked-files=all --ignored > "$STATUS_OUT"\n',
    );
    gitOk(["add", "scripts/gates.sh"]);
    const r = run(copy, ".githooks/pre-commit", [], { STATUS_OUT: out });
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(out, "utf8")).toBe("!! .venv\n!! node_modules\n");
  });

  it("needs no identity or signing from the user's config", SLOW, () => {
    restore();
    stageNote();
    const config = join(tmp, "gitconfig-signing");
    writeFileSync(config, "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n[user]\n\tuseConfigOnly = true\n");
    const extra = {
      GIT_CONFIG_GLOBAL: config,
      GIT_AUTHOR_NAME: undefined,
      GIT_AUTHOR_EMAIL: undefined,
      GIT_COMMITTER_NAME: undefined,
      GIT_COMMITTER_EMAIL: undefined,
    };
    const plain = git(["commit-tree", "-m", "probe", "HEAD^{tree}"], copy, extra);
    expect(plain.status, plain.out).not.toBe(0);
    const r = run(copy, ".githooks/pre-commit", [], extra);
    expect(r.status, r.out).toBe(0);
  });

  it("takes less than 2 seconds on the clean tree (best of 5)", SLOW, () => {
    restore();
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      const r = run(copy, ".githooks/pre-commit", []);
      times.push(performance.now() - start);
      expect(r.status, r.out).toBe(0);
    }
    expect(Math.min(...times), times.map((t) => t.toFixed(0)).join(" ")).toBeLessThan(2000);
  });
});

describe("commit-msg", () => {
  let n = 0;
  function check(message: string, extra: Record<string, string> = {}): Result {
    const file = join(tmp, `message-${n++}`);
    writeFileSync(file, message);
    return run(copy, "bash", ["scripts/check-commit-msg.sh", file], extra);
  }
  const commentChar = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.commentChar", GIT_CONFIG_VALUE_0: ";" };

  it("refuses a message with Japanese and prints the line", () => {
    for (const extra of [{}, { LC_ALL: "C" }]) {
      const r = check(`Add a note\n\nThe note says ${JA}.\n`, extra);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(`The note says ${JA}.`);
    }
  });

  it("accepts an English message whose comment lines contain Japanese", () => {
    const hash = check(`Add a note\n\n# ${JA}\n`);
    expect(hash.status, hash.out).toBe(0);
    const semicolon = check(`Add a note\n\n; ${JA}\n`, commentChar);
    expect(semicolon.status, semicolon.out).toBe(0);
    const notComment = check(`Add a note\n\n# ${JA}\n`, commentChar);
    expect(notComment.status, notComment.out).toBe(1);
  });

  it("ignores everything below the scissors line of git commit -v", () => {
    const below = check(`Add a note\n# ${SCISSORS}\ndiff --git a/note b/note\n+${JA}\n`);
    expect(below.status, below.out).toBe(0);
    const comments = check(`Add a note\n# ${SCISSORS}\n# Do not modify\n#\ndiff --git c/note i/note\n+${JA}\n`);
    expect(comments.status, comments.out).toBe(0);
    const above = check(`Add a note\n${JA}\n# ${SCISSORS}\n`);
    expect(above.status, above.out).toBe(1);
  });

  it("checks the lines below a scissors line typed into the message", () => {
    const typed = check(`Add a note\n# ${SCISSORS}\n${JA}\n`);
    expect(typed.status, typed.out).toBe(1);
    const fakeDiff = check(`Add a note\n# ${SCISSORS}\n${JA}\ndiff --git a/note b/note\n`);
    expect(fakeDiff.status, fakeDiff.out).toBe(1);
  });

  it("refuses git commit -m with Japanese below a typed scissors line", SLOW, () => {
    restore();
    stageNote();
    const r = git(["commit", "-m", `Add a note\n# ${SCISSORS}\n${JA}`]);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain(JA);
    expect(head()).toBe(base);
  });

  it("exits 2 under a locale that does not exist, for the message check and for G-MD-ENGLISH", SLOW, () => {
    restore();
    for (const f of ["scripts/check-commit-msg.sh", "scripts/gates.sh"]) {
      const path = join(copy, f);
      const text = readFileSync(path, "utf8");
      const broken = text.replace("export LC_ALL=C.UTF-8\n", "export LC_ALL=xx_XX.UTF-8\n");
      expect(broken, f).not.toBe(text);
      writeFileSync(path, broken);
    }
    try {
      const message = check("Add a note\n");
      expect(message.status, message.out).toBe(2);
      const gate = run(copy, "bash", ["scripts/gates.sh", "G-MD-ENGLISH"]);
      expect(gate.status, gate.out).toBe(2);
    } finally {
      restore();
    }
  });

  it("exits 2 when the search fails", () => {
    const shim = join(tmp, "grep-shim");
    mkdirSync(shim, { recursive: true });
    const grep = ok(tmp, "bash", ["-c", "command -v grep"]);
    // Only the search of the message fails; the locale probe before it reaches the real grep.
    writeFileSync(
      join(shim, "grep"),
      `#!/bin/sh\ninput=$(cat)\ncase $input in *"Add a note"*) exit 2 ;; esac\nprintf '%s\\n' "$input" | ${grep} "$@"\n`,
      { mode: 0o755 },
    );
    const r = check("Add a note\n", { PATH: `${shim}:${env.PATH}` });
    expect(r.status, r.out).toBe(2);
  });

  it("exits 2 when the file is missing or not a file", () => {
    const missing = run(copy, "bash", ["scripts/check-commit-msg.sh", join(tmp, "no-such-message")]);
    expect(missing.status, missing.out).toBe(2);
    const dir = run(copy, "bash", ["scripts/check-commit-msg.sh", tmp]);
    expect(dir.status, dir.out).toBe(2);
  });

  it("refuses git commit -m with Japanese in the clone and in a linked worktree", SLOW, () => {
    restore();
    stageNote();
    const main = git(["commit", "-m", JA]);
    expect(main.status, main.out).not.toBe(0);
    expect(main.out).toContain(JA);
    expect(head()).toBe(base);

    const wt = join(tmp, "worktree");
    gitOk(["worktree", "add", "-q", "-b", "wt", wt, base]);
    try {
      linkDependencies(wt);
      stageNote(wt);
      const refused = git(["commit", "-m", JA], wt);
      expect(refused.status, refused.out).not.toBe(0);
      expect(refused.out).toContain("All gates passed.");
      expect(refused.out).toContain(JA);
      expect(head(wt)).toBe(base);
      const accepted = git(["commit", "-m", "Add a note"], wt);
      expect(accepted.status, accepted.out).toBe(0);
      expect(head(wt)).not.toBe(base);
    } finally {
      gitOk(["worktree", "remove", "--force", wt]);
      gitOk(["branch", "-q", "-D", "wt"]);
    }
  });

  it("stores no comment line of a git commit -m message", SLOW, () => {
    restore();
    stageNote();
    const r = git(["commit", "-m", `Add a note\n# ${JA}`]);
    expect(r.status, r.out).toBe(0);
    expect(gitOk(["log", "-1", "--format=%B"])).toBe("Add a note");
  });
});

describe("the main checkout", () => {
  it("has the same local config and status after the tests", () => {
    expect(rootState()).toBe(rootBefore);
  });
});
