import type { Data, DataMap } from "../data/index.ts";
import type { Env, Path } from "../expr/value.ts";
import type { Under } from "./expressions.ts";
import type { Source, SourceMap } from "./load.ts";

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
// share the document-wide repeat count (5.6). `resolve` replaces a table of `cases` alone by the branch
// it chooses (5.7), repeatedly, and returns the branch with its path.
export interface Expansion {
  readonly params: Env;
  walk(node: Source, env: Env, path: Path, key: Under): Data;
  walkPlane(node: SourceMap, env: Env, path: Path, stack: IncludeStack): DataMap;
  resolve(node: Source, env: Env, path: Path): [Source, Path];
}
