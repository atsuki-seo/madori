import { type RuleCode, type SchemaCode, SEVERITIES, type ValidateCode } from "../generated/rule-codes.ts";

export type Severity = "error" | "warning" | "info";

export interface Issue {
  severity: Severity;
  code: SchemaCode | ValidateCode;
  message: string;
}

// The severity always comes from rules.yaml (S52).
export function severityOf(code: RuleCode): Severity {
  return SEVERITIES[code];
}

export function issue(code: Issue["code"], message: string): Issue {
  return { severity: severityOf(code), code, message };
}

// rules.yaml lists EDG-02 and EQP-02 as errors, but SPEC 8.3 makes their parenthetical cases warnings:
// a one-sided wall without `beyond` (S79), and wall equipment whose overlap with an opening cannot be
// decided because a height is unknown (S80).
export function parentheticalWarning(code: "EDG-02" | "EQP-02", message: string): Issue {
  return { severity: "warning", code, message };
}
