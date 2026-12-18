// Runs the SPEC appendix B commands for every example with the madori CLI, in a copy of `spec/examples/`.
// Usage: npx tsx scripts/run-examples.ts <dir>   (creates <dir>/examples and prints each command's result)

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const EXAMPLES = join(ROOT, "spec", "examples");
export const CLI = join(ROOT, "src", "cli", "madori.mjs");

export interface Run {
  args: string[];
  status: number | null;
  stdout: string;
  stderr: string;
}

// The commands that remake `spec/examples/build/`, in dependency order: resolved documents (from
// `<name>.src.yaml` or `<name>.changes.yaml`), validation of every build input, then builds (from a
// resolved document made here, or from `<name>.yaml`).
export function commands(): string[][] {
  const outputs = readdirSync(join(EXAMPLES, "build")).sort();
  const resolved = outputs.filter((f) => f.endsWith(".resolved.yaml")).map((f) => f.slice(0, -".resolved.yaml".length));
  const built = outputs.filter((f) => f.endsWith(".build.yaml")).map((f) => f.slice(0, -".build.yaml".length));
  const out: string[][] = [];
  for (const name of resolved) {
    if (existsSync(join(EXAMPLES, `${name}.src.yaml`))) out.push(["evaluate", `examples/${name}.src.yaml`]);
    else if (existsSync(join(EXAMPLES, `${name}.changes.yaml`))) out.push(["evaluate", "--changes", `examples/${name}.changes.yaml`]);
    else throw new Error(`no source for build/${name}.resolved.yaml`);
  }
  const inputs = built.map((name) => {
    if (resolved.includes(name)) return `examples/build/${name}.resolved.yaml`;
    if (existsSync(join(EXAMPLES, `${name}.yaml`))) return `examples/${name}.yaml`;
    throw new Error(`no source for build/${name}.build.yaml`);
  });
  out.push(["validate", ...inputs]);
  for (const input of inputs) out.push(["build", input]);
  return out;
}

// Copies the examples without `build/`, so every output is made by the CLI and none is left over.
export function runExamples(dir: string): Run[] {
  rmSync(join(dir, "examples"), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(EXAMPLES, join(dir, "examples"), { recursive: true, filter: (src) => src !== join(EXAMPLES, "build") });
  return commands().map((args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
    return { args, status: r.status, stdout: r.stdout, stderr: r.stderr };
  });
}

// The lines that say why a command failed: stderr, and validate's summary of each failing document.
export function failure(r: Run): string {
  const lines = `${r.stdout}${r.stderr}`.split("\n").filter((l) => /^\S/.test(l) && !/: 0 errors,/.test(l));
  return lines.join(" | ");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (dir === undefined) {
    console.error("usage: npx tsx scripts/run-examples.ts <dir>");
    process.exit(1);
  }
  const runs = runExamples(resolve(dir));
  for (const r of runs) {
    console.log(`madori ${r.args.join(" ")} -> exit ${r.status}`);
    if (r.status !== 0) console.log(`  ${failure(r)}`);
  }
  process.exitCode = runs.every((r) => r.status === 0) ? 0 : 1;
}
