import rules from "../generated/rules.json" with { type: "json" };

export type Severity = "error" | "warning" | "info";

export interface Issue {
  severity: Severity;
  code: string;
  message: string;
}

const SEVERITY: ReadonlyMap<string, Severity> = new Map(rules.map((r) => [r.code, r.severity as Severity]));

// The severity always comes from rules.yaml (S52).
export function issue(code: string, message: string): Issue {
  const severity = SEVERITY.get(code);
  if (severity === undefined) throw new Error(`unknown rule code ${code}`);
  return { severity, code, message };
}

// rules.yaml lists EDG-02 and EQP-02 as errors, but SPEC 8.3 makes their parenthetical cases warnings:
// a one-sided wall without `beyond` (S79), and wall equipment whose overlap with an opening cannot be
// decided because a height is unknown (S80).
export function parentheticalWarning(code: "EDG-02" | "EQP-02", message: string): Issue {
  return { severity: "warning", code, message };
}
