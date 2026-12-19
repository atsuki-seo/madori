import type { DeriveCode } from "../generated/rule-codes.ts";
import type { Issue, Severity } from "../validate/issue.ts";
import { severityOf } from "../validate/issue.ts";

export interface BuildIssue {
  readonly code: Issue["code"] | DeriveCode;
  readonly severity: Severity;
  readonly message: string;
  readonly refs?: readonly string[];
}

export function drv(code: DeriveCode, refs: readonly string[], message: string): BuildIssue {
  return { code, severity: severityOf(code), refs, message };
}
