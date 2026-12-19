import { describe, expect, expectTypeOf, it } from "vitest";
import { type BuildIssue, drv } from "../src/core/build/issues.ts";
import { readSource } from "../src/core/evaluate/load.ts";
import { EvalError } from "../src/core/expr/value.ts";
import {
  CHANGE_CODES,
  type ChangeCode,
  DERIVE_CODES,
  type DeriveCode,
  EVALUATE_CODES,
  type EvaluateCode,
  SCHEMA_CODES,
  type SchemaCode,
  VALIDATE_CODES,
  type ValidateCode,
} from "../src/core/generated/rule-codes.ts";
import rules from "../src/core/generated/rules.json" with { type: "json" };
import { type Issue, issue, parentheticalWarning } from "../src/core/validate/issue.ts";

describe("generated rule codes (S2)", () => {
  it("holds the codes of each stage of rules.yaml, in its order, and no other stage", () => {
    const want: Record<string, string[]> = {};
    for (const r of rules) (want[r.stage] ??= []).push(r.code);
    expect({
      evaluate: EVALUATE_CODES,
      schema: SCHEMA_CODES,
      validate: VALIDATE_CODES,
      change: CHANGE_CODES,
      derive: DERIVE_CODES,
    }).toEqual(want);
  });
});

// vitest does not type-check, so the expectations below are checked by G-MD-TYPES, where an expect-error
// directive that meets no error is itself an error. Each such line follows one that differs only in the code.
describe("each code type is exactly the union of the stages it carries (S8)", () => {
  it("results and relays", () => {
    expectTypeOf<Issue["code"]>().toEqualTypeOf<SchemaCode | ValidateCode>();
    expectTypeOf<BuildIssue["code"]>().toEqualTypeOf<SchemaCode | ValidateCode | DeriveCode>();
    expectTypeOf<EvalError["code"]>().toEqualTypeOf<EvaluateCode | SchemaCode | ChangeCode>();
    expectTypeOf(readSource).parameter(2).toEqualTypeOf<EvaluateCode | ChangeCode>();
  });

  it("producers", () => {
    expectTypeOf(issue).parameter(0).toEqualTypeOf<SchemaCode | ValidateCode>();
    expectTypeOf(drv).parameter(0).toEqualTypeOf<DeriveCode>();
  });
});

describe("producers reject a code that does not exist (S3) or belongs to another stage (S4)", () => {
  it("EvalError", () => {
    expectTypeOf(EvalError).toBeConstructibleWith("EVL-01", [], "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(EvalError).toBeConstructibleWith("EVL-99", [], "");
    expectTypeOf(EvalError).toBeConstructibleWith("SCH-01", [], "");
    // @ts-expect-error ID-01 is a validation code
    expectTypeOf(EvalError).toBeConstructibleWith("ID-01", [], "");
    expectTypeOf(EvalError).toBeConstructibleWith("CHG-01", [], "");
    // @ts-expect-error DRV-01 is a derivation code
    expectTypeOf(EvalError).toBeConstructibleWith("DRV-01", [], "");
  });

  it("issue", () => {
    expectTypeOf(issue).toBeCallableWith("ID-01", "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(issue).toBeCallableWith("EVL-99", "");
    expectTypeOf(issue).toBeCallableWith("SCH-01", "");
    // @ts-expect-error EVL-01 is an evaluation code
    expectTypeOf(issue).toBeCallableWith("EVL-01", "");
    expectTypeOf(issue).toBeCallableWith("UNT-01", "");
    // @ts-expect-error DRV-01 is a derivation code
    expectTypeOf(issue).toBeCallableWith("DRV-01", "");
  });

  it("drv", () => {
    expectTypeOf(drv).toBeCallableWith("DRV-01", [], "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(drv).toBeCallableWith("EVL-99", [], "");
    expectTypeOf(drv).toBeCallableWith("DRV-02", [], "");
    // @ts-expect-error EVL-01 is an evaluation code
    expectTypeOf(drv).toBeCallableWith("EVL-01", [], "");
    expectTypeOf(drv).toBeCallableWith("DRV-03", [], "");
    // @ts-expect-error ID-01 is a validation code
    expectTypeOf(drv).toBeCallableWith("ID-01", [], "");
  });

  it("parentheticalWarning", () => {
    expectTypeOf(parentheticalWarning).toBeCallableWith("EDG-02", "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(parentheticalWarning).toBeCallableWith("EVL-99", "");
    expectTypeOf(parentheticalWarning).toBeCallableWith("EQP-02", "");
    // @ts-expect-error EDG-01 has no parenthetical warning
    expectTypeOf(parentheticalWarning).toBeCallableWith("EDG-01", "");
  });

  it("readSource", () => {
    const readFile = () => undefined;
    expectTypeOf(readSource).toBeCallableWith(readFile, "", "EVL-09", [], "");
    // @ts-expect-error EVL-99 is not a rule code
    expectTypeOf(readSource).toBeCallableWith(readFile, "", "EVL-99", [], "");
    expectTypeOf(readSource).toBeCallableWith(readFile, "", "CHG-01", [], "");
    // @ts-expect-error ID-01 is a validation code
    expectTypeOf(readSource).toBeCallableWith(readFile, "", "ID-01", [], "");
  });
});
