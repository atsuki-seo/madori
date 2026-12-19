import { describe, expect, expectTypeOf, it } from "vitest";
import { drv } from "../src/core/build/issues.ts";
import { EvalError } from "../src/core/expr/value.ts";
import { CODES_BY_STAGE, RULE_CODES } from "../src/core/generated/rule-codes.ts";
import rules from "../src/core/generated/rules.json" with { type: "json" };
import { issue } from "../src/core/validate/issue.ts";

describe("generated rule codes (S2)", () => {
  it("lists every code of rules.yaml in its order", () => {
    expect(RULE_CODES).toEqual(rules.map((r) => r.code));
  });

  it("groups the codes by the stage rules.yaml gives them", () => {
    const want: Record<string, string[]> = {};
    for (const r of rules) (want[r.stage] ??= []).push(r.code);
    expect(CODES_BY_STAGE).toEqual(want);
  });
});

// vitest does not type-check, so these expectations are checked by G-MD-TYPES, where an expect-error
// directive that meets no error is itself an error.
describe("producers take only the codes of their stage (S3, S4)", () => {
  it("EvalError", () => {
    expectTypeOf(EvalError).toBeConstructibleWith("EVL-01", [], "");
    expectTypeOf(EvalError).toBeConstructibleWith("SCH-01", [], "");
    expectTypeOf(EvalError).toBeConstructibleWith("CHG-01", [], "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(EvalError).toBeConstructibleWith("EVL-99", [], "");
    // @ts-expect-error ID-01 is a validation code
    expectTypeOf(EvalError).toBeConstructibleWith("ID-01", [], "");
  });

  it("issue", () => {
    expectTypeOf(issue).toBeCallableWith("ID-01", "");
    expectTypeOf(issue).toBeCallableWith("SCH-01", "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(issue).toBeCallableWith("EVL-99", "");
    // @ts-expect-error EVL-01 is an evaluation code
    expectTypeOf(issue).toBeCallableWith("EVL-01", "");
  });

  it("drv", () => {
    expectTypeOf(drv).toBeCallableWith("DRV-01", [], "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(drv).toBeCallableWith("EVL-99", [], "");
    // @ts-expect-error ID-01 is a validation code
    expectTypeOf(drv).toBeCallableWith("ID-01", [], "");
  });
});
