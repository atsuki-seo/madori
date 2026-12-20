import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
}

interface Job {
  steps: Step[];
  [key: string]: unknown;
}

interface Workflow {
  on: unknown;
  permissions: unknown;
  concurrency: unknown;
  jobs: Record<string, Job>;
}

const NODE = "24.22.3";
const PYTHON = "3.14.10";
const JOBS = ["fixtures", "gates"];

const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as Workflow;
const job = (name: string) => workflow.jobs[name]!;
const using = (name: string, action: string) => job(name).steps.filter((s) => s.uses?.startsWith(`actions/${action}@`));
const only = (steps: Step[]) => {
  expect(steps).toHaveLength(1);
  return steps[0]!;
};

describe("the CI workflow", () => {
  it("has exactly the jobs fixtures and gates", () => {
    expect(Object.keys(workflow.jobs)).toEqual(JOBS);
  });

  it("runs on pushes to main and on pull requests, with no filter", () => {
    expect(workflow.on).toEqual({ push: { branches: ["main"] }, pull_request: null });
  });

  it("reads the repository contents only", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("groups runs by event and ref and cancels in progress only for pull requests", () => {
    expect(workflow.concurrency).toEqual({
      group: "ci-${{ github.event_name }}-${{ github.ref }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
  });

  it("references every action by a major tag", () => {
    const uses = Object.values(workflow.jobs).flatMap((j) => j.steps.flatMap((s) => (s.uses === undefined ? [] : [s.uses])));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^actions\/[\w-]+@v\d+$/);
  });

  it.each(JOBS)("job %s has only runs-on, timeout-minutes, and steps", (name) => {
    expect(Object.keys(job(name)).sort()).toEqual(["runs-on", "steps", "timeout-minutes"]);
    for (const step of job(name).steps) {
      for (const key of Object.keys(step)) expect(["name", "uses", "with", "run"]).toContain(key);
    }
  });

  it.each(JOBS)("job %s stops after 20 minutes", (name) => {
    expect(job(name)["timeout-minutes"]).toBe(20);
  });

  it.each(JOBS)("job %s runs on ubuntu-24.04 with the pinned Node and Python", (name) => {
    expect(job(name)["runs-on"]).toBe("ubuntu-24.04");
    expect(only(using(name, "setup-node")).with?.["node-version"]).toBe(NODE);
    expect(only(using(name, "setup-python")).with?.["python-version"]).toBe(PYTHON);
  });

  it.each(JOBS)("job %s installs the Python packages unconditionally, with pip's cache keyed on them", (name) => {
    expect(only(using(name, "setup-python")).with).toEqual({
      "python-version": PYTHON,
      cache: "pip",
      "cache-dependency-path": "conformance/requirements.txt",
    });
    expect(job(name).steps.filter((s) => s.run?.includes("pip install")).map((s) => s.run)).toEqual([
      "python -m venv .venv\n.venv/bin/pip install -r conformance/requirements.txt\n",
    ]);
  });

  it.each([
    [
      "fixtures",
      [
        "python -m venv .venv\n.venv/bin/pip install -r conformance/requirements.txt\n",
        'test "$(.venv/bin/python3 --version)" = "Python 3.14.10"\ntest "$(node --version)" = v24.22.3\n',
        "bash scripts/gates.sh G-MD-FIXTURES-FRESH",
      ],
    ],
    [
      "gates",
      [
        "python -m venv .venv\n.venv/bin/pip install -r conformance/requirements.txt\n",
        "npm ci",
        "bash scripts/gates.sh --except G-MD-FIXTURES-FRESH",
      ],
    ],
  ])("job %s runs exactly these commands", (name, runs) => {
    expect(job(name).steps.flatMap((s) => (s.run === undefined ? [] : [s.run]))).toEqual(runs);
  });
});

const checkout = (fetchDepth: boolean): Step =>
  fetchDepth ? { uses: "actions/checkout@v5", with: { "fetch-depth": 0 } } : { uses: "actions/checkout@v5" };
const setupNode = (cache: boolean): Step => ({
  uses: "actions/setup-node@v5",
  with: cache ? { "node-version": NODE, cache: "npm" } : { "node-version": NODE },
});
const setupPython: Step = {
  uses: "actions/setup-python@v6",
  with: { "python-version": PYTHON, cache: "pip", "cache-dependency-path": "conformance/requirements.txt" },
};
const installPython: Step = {
  name: "Install Python dependencies",
  run: "python -m venv .venv\n.venv/bin/pip install -r conformance/requirements.txt\n",
};

describe("the whole CI workflow", () => {
  it("has no top-level key besides name, on, permissions, concurrency, and jobs (no env or defaults)", () => {
    expect(Object.keys(workflow).sort()).toEqual(["concurrency", "jobs", "name", "on", "permissions"]);
  });

  it.each([
    [
      "fixtures",
      [
        checkout(false),
        setupNode(false),
        setupPython,
        installPython,
        {
          name: "Check the tool versions",
          run: `test "$(.venv/bin/python3 --version)" = "Python ${PYTHON}"\ntest "$(node --version)" = v${NODE}\n`,
        },
        { run: "bash scripts/gates.sh G-MD-FIXTURES-FRESH" },
      ],
    ],
    [
      "gates",
      [
        checkout(true),
        setupNode(true),
        setupPython,
        installPython,
        { run: "npm ci" },
        { run: "bash scripts/gates.sh --except G-MD-FIXTURES-FRESH" },
      ],
    ],
  ])("job %s has exactly these steps", (name, steps) => {
    expect(job(name).steps).toEqual(steps);
  });
});

describe("the local tools", () => {
  it("are the versions CI pins", () => {
    expect(process.version).toBe(`v${NODE}`);
    const r = spawnSync(".venv/bin/python3", ["--version"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(`Python ${PYTHON}`);
  });
});
