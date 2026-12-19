import type { Data, DataMap } from "../evaluate/data.ts";
import { Rational } from "../num/rational.ts";
import type { Severity } from "../validate/issue.ts";
import { issue } from "../validate/issue.ts";
import { nearestDouble } from "../validate/schema.ts";

export interface BuildIssue {
  readonly code: string;
  readonly severity: Severity;
  readonly message: string;
  readonly refs?: readonly string[];
}

type DrvCode = "DRV-01" | "DRV-02" | "DRV-03" | "DRV-04" | "DRV-05";

export function drv(code: DrvCode, refs: readonly string[], message: string): BuildIssue {
  const { severity } = issue(code, message);
  return { code, severity, refs, message };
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
