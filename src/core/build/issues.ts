import type { Data, DataMap } from "../data/index.ts";
import { Rational } from "../num/rational.ts";
import type { DeriveCode } from "../generated/rule-codes.ts";
import type { Issue, Severity } from "../validate/issue.ts";
import { severityOf } from "../validate/issue.ts";
import { nearestDouble } from "../validate/schema.ts";

export interface BuildIssue {
  readonly code: Issue["code"] | DeriveCode;
  readonly severity: Severity;
  readonly message: string;
  readonly refs?: readonly string[];
}

export function drv(code: DeriveCode, refs: readonly string[], message: string): BuildIssue {
  return { code, severity: severityOf(code), refs, message };
}

export function field(d: DataMap | undefined, key: string): Data | undefined {
  return d !== undefined && Object.hasOwn(d, key) ? d[key] : undefined;
}

export function list(d: DataMap | undefined, key: string): readonly DataMap[] {
  return (field(d, key) ?? []) as readonly DataMap[];
}

export function toDouble(v: Data | undefined): number | undefined {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Rational) return nearestDouble(v);
  return undefined;
}
