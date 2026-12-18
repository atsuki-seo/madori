import type { Env, Path } from "../expr/value.ts";
import type { Data, DataMap } from "./data.ts";
import type { Source, SourceMap } from "./load.ts";

export type Feature = "components" | "imports" | "include" | "rules";

// Thrown by the parts of evaluation that later tasks fill in. It is not an EvalError: a document that
// reaches it gets no verdict at all, and the conformance runner reports the case as an adapter failure.
export class NotImplementedError extends Error {
  constructor(readonly feature: Feature) {
    super(`${feature} is not implemented yet`);
    this.name = "NotImplementedError";
  }
}

export interface IncludeFrame {
  // The component's full name in the component table (`alias.name` for a library component).
  readonly name: string;
  // The library alias the component came from; undefined for a document component.
  readonly ns: string | undefined;
}
export type IncludeStack = readonly IncludeFrame[];

// What evaluation hands to components (include) and rules. `walk` evaluates any source value at `path`
// under `env` (`key` is the field name the value sits under, which decides text fields and node-table
// keys); `walkPlane` evaluates a level, building floor, or component body: its own elements, then the
// array form of nodes (5.8), then its `include` entries in order (5.9), merged into one fragment. Both
// share the document-wide repeat count (5.6).
export interface Expansion {
  readonly params: Env;
  walk(node: Source, env: Env, path: Path, key: string | undefined): Data;
  walkPlane(node: SourceMap, env: Env, path: Path, stack: IncludeStack): DataMap;
}
