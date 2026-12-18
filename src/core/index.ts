import { applyChangesFile } from "./changes/index.ts";
import type { DataMap } from "./evaluate/data.ts";
import { type EvaluateOptions, evaluateFile } from "./evaluate/index.ts";
import type { ReadFile } from "./evaluate/load.ts";
import { EvalError } from "./expr/value.ts";
import type { Issue } from "./validate/issue.ts";
import { schemaIssues } from "./validate/schema.ts";

export type { Data, DataMap } from "./evaluate/data.ts";
export type { EvaluateOptions } from "./evaluate/index.ts";
export type { ReadFile } from "./evaluate/load.ts";
export { EvalError } from "./expr/value.ts";
export type { Issue } from "./validate/issue.ts";

export type Document = DataMap;
export type BuildOutput = Record<string, unknown>;
export type Ruleset = Record<string, unknown>;

export type EvalResult = { ok: true; doc: Document } | { ok: false; error: EvalError };

export type BuildResult = { ok: true; result: BuildOutput } | { ok: false; items: Issue[] };

export function evaluate(entryPath: string, opts: EvaluateOptions): EvalResult {
  try {
    return { ok: true, doc: evaluateFile(entryPath, opts) };
  } catch (err) {
    if (err instanceof EvalError) return { ok: false, error: err };
    throw err;
  }
}

export function applyChanges(changesPath: string, opts: { readFile: ReadFile }): EvalResult {
  try {
    return { ok: true, doc: applyChangesFile(changesPath, opts.readFile, schemaIssues) };
  } catch (err) {
    if (err instanceof EvalError) return { ok: false, error: err };
    throw err;
  }
}

export function validate(_doc: Document): { items: Issue[] } {
  throw new Error("not implemented");
}

export function build(_doc: Document, _opts?: { ruleset?: Ruleset; source?: string }): BuildResult {
  throw new Error("not implemented");
}
