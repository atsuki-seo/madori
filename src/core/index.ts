import { type BuildOptions, type BuildResult, buildDocument } from "./build/index.ts";
import { applyChangesFile } from "./changes/index.ts";
import type { DataMap } from "./data/index.ts";
import { type EvaluateOptions, evaluateFile } from "./evaluate/index.ts";
import type { ReadFile } from "./evaluate/load.ts";
import { EvalError } from "./expr/value.ts";
import { validate } from "./validate/index.ts";

export type { BuildOptions, BuildOutput, BuildResult } from "./build/index.ts";
export { type Ruleset, RulesetError } from "./build/ruleset.ts";
export type { Data, DataMap } from "./data/index.ts";
export type { EvaluateOptions } from "./evaluate/index.ts";
export type { ReadFile } from "./evaluate/load.ts";
export { EvalError } from "./expr/value.ts";
export { validate } from "./validate/index.ts";
export type { Issue } from "./validate/issue.ts";

export type Document = DataMap;

export type EvalResult = { ok: true; doc: Document } | { ok: false; error: EvalError };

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
    return { ok: true, doc: applyChangesFile(changesPath, opts.readFile, (doc) => validate(doc).items) };
  } catch (err) {
    if (err instanceof EvalError) return { ok: false, error: err };
    throw err;
  }
}

export function build(doc: Document, opts?: BuildOptions): BuildResult {
  const built = buildDocument(doc, opts);
  return built.ok ? { ok: true, result: built.result } : built;
}
