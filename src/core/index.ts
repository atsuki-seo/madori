export type Document = Record<string, unknown>;
export type BuildOutput = Record<string, unknown>;
export type Ruleset = Record<string, unknown>;

// Paths are POSIX; the core resolves relative paths before calling this.
export type ReadFile = (path: string) => Uint8Array;

export interface EvalError {
  code: string;
  path: (string | number)[];
  message: string;
}

export type EvalResult = { ok: true; doc: Document } | { ok: false; error: EvalError };

export interface Issue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
}

export type BuildResult = { ok: true; result: BuildOutput } | { ok: false; items: Issue[] };

export function evaluate(
  _entryPath: string,
  _opts: { readFile: ReadFile; params?: Record<string, string> },
): EvalResult {
  throw new Error("not implemented");
}

export function applyChanges(_changesPath: string, _opts: { readFile: ReadFile }): EvalResult {
  throw new Error("not implemented");
}

export function validate(_doc: Document): { items: Issue[] } {
  throw new Error("not implemented");
}

export function build(_doc: Document, _opts?: { ruleset?: Ruleset; source?: string }): BuildResult {
  throw new Error("not implemented");
}
