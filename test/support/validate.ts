import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import validateAdapter from "../../scripts/adapters/validate.ts";
import { type Fixture, parseFixture, severityCodes, type Value } from "../../scripts/lib/fixtures.ts";

const DIR = "conformance/fixtures/validate";

export function validateFixtures(): Fixture[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map(loadValidateFixture);
}

// A fresh copy, free to modify.
export function loadValidateFixture(file: string): Fixture {
  return parseFixture(`validate/${file}`, readFileSync(join(DIR, file), "utf8"));
}

// "<severity> <code>" pairs, the unit compared with the reference implementation (plan D14).
export type CodeFilter = (severityCode: string) => boolean;

export function onlyPrefixes(prefixes: readonly string[]): CodeFilter {
  return (sc) => prefixes.includes(sc.split(" ")[1]!.split("-")[0]!);
}

export function expectedCodes(fixture: Fixture): Set<string> {
  if (!("ok" in fixture.expect)) throw new Error(`${fixture.id}: the reference did not return a report`);
  return severityCodes((fixture.expect.ok as { items: Value }).items);
}

export function actualCodes(fixture: Fixture): Set<string> {
  const r = validateAdapter(fixture.input) as { ok: { items: Value } };
  return severityCodes(r.ok.items);
}

// The pairs that only one side reports, among those the filter keeps. Both empty means the fixture
// matches for these codes.
export function codeDifference(fixture: Fixture, keep: CodeFilter): { missing: string[]; extra: string[] } {
  const expected = [...expectedCodes(fixture)].filter(keep);
  const actual = [...actualCodes(fixture)].filter(keep);
  return {
    missing: expected.filter((x) => !actual.includes(x)).sort(),
    extra: actual.filter((x) => !expected.includes(x)).sort(),
  };
}
