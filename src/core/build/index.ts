import pkg from "../../../package.json" with { type: "json" };
import type { DataMap } from "../data/index.ts";
import type { Issue } from "../validate/issue.ts";
import { validateDocument } from "../validate/index.ts";
import type { DocModel } from "../validate/model.ts";
import { surroundings } from "./exterior.ts";
import type { BuildIssue } from "./issues.ts";
import { DEFAULT_RULESET, parseRuleset, type Ruleset } from "./ruleset.ts";
import { deriveUnit, type UnitOutput } from "./unit.ts";

const GENERATOR = { name: "madori-ts", version: pkg.version } as const;

export type BuildOutput = {
  build: {
    generator: { name: string; version: string };
    ruleset: { id: string; version: string };
    source: string | null;
    madori: string;
  };
  units: UnitOutput[];
  issues: BuildIssue[];
};

export type BuildResult = { ok: true; result: BuildOutput } | { ok: false; items: Issue[] };

export interface BuildOptions {
  readonly ruleset?: Ruleset;
  readonly source?: string;
}

export function buildDocument(
  doc: DataMap,
  opts: BuildOptions = {},
): { ok: true; result: BuildOutput; model: DocModel } | { ok: false; items: Issue[] } {
  const rules = parseRuleset(opts.ruleset ?? DEFAULT_RULESET);
  const { items: report, model } = validateDocument(doc);
  const errors = report.filter((i) => i.severity === "error");
  if (errors.length > 0 || model === undefined) return { ok: false, items: errors };
  const issues: BuildIssue[] = report.map(({ code, severity, message }) => ({ code, severity, message }));
  const units: UnitOutput[] = [];
  for (const b of model.buildings) {
    const around = b.floors === undefined ? undefined : surroundings(b);
    b.units.forEach((_, i) => units.push(deriveUnit(b, i, around, rules, issues)));
  }
  return {
    ok: true,
    result: {
      build: {
        generator: GENERATOR,
        ruleset: { id: rules.id, version: rules.version },
        source: opts.source ?? null,
        madori: doc.madori as string,
      },
      units,
      issues,
    },
    model,
  };
}
