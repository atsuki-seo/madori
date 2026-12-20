// G-MD-EXAMPLES: remakes `spec/examples/build/` with the madori CLI in a temp directory and compares each
// file with the bundled one in plan D14 units. Exits 1 on any mismatch, failed command, or change to spec/.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { compareExpect, decode, type Fixture } from "./lib/fixtures.ts";
import { EXAMPLES, failure, runExamples } from "./run-examples.ts";

function readYaml(path: string) {
  return decode(parse(readFileSync(path, "utf8"), { version: "1.2", intAsBigInt: true }));
}

if (readdirSync(join(EXAMPLES, "build")).length === 0) {
  console.log("FAIL spec/examples/build holds no files to compare");
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), "madori-examples-"));
const problems: string[] = [];
let matched = 0;
try {
  for (const r of runExamples(dir)) {
    if (r.status !== 0) problems.push(`madori ${r.args.join(" ")} exited ${r.status}: ${failure(r)}`);
  }
  const expected = readdirSync(join(EXAMPLES, "build")).sort();
  const made = readdirSync(join(dir, "examples", "build")).sort();
  for (const extra of made.filter((f) => !expected.includes(f))) problems.push(`build/${extra}: not in spec/examples/build`);
  for (const file of expected) {
    const actual = join(dir, "examples", "build", file);
    if (!existsSync(actual)) {
      problems.push(`build/${file}: not made`);
      continue;
    }
    const fixture: Fixture = {
      id: `examples/build/${file}`,
      kind: file.endsWith(".build.yaml") ? "build" : "evaluate",
      input: null,
      expect: { ok: readYaml(join(EXAMPLES, "build", file)) },
      nearSites: 0,
      correctlyRounded: [],
    };
    const verdict = compareExpect(fixture, { ok: readYaml(actual) });
    if (verdict.match) matched++;
    else problems.push(`build/${file}: ${verdict.reason}`);
  }
  const dirty = execFileSync("git", ["status", "--porcelain", "--", "spec/"], {
    cwd: join(EXAMPLES, "..", ".."),
    encoding: "utf8",
  });
  if (dirty !== "") problems.push(`spec/ changed:\n${dirty.trimEnd()}`);
  console.log(`examples: ${expected.length} files, ${matched} match`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
for (const p of problems) console.log(`FAIL ${p}`);
process.exit(problems.length === 0 ? 0 : 1);
