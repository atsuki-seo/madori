// Contract for P3-2 (SPEC 5.9, 5.10, 6.2 steps 3-4).
//
// `buildComponentTable` runs once, right after `loadImports`, with the top-level `components` value as
// read (undefined when absent) and the libraries. It returns every component by its full name: library
// components as `alias.name` (ns = alias), document components by name (ns = undefined; a name that is
// not an id is EVL-12 at ["components", name]).
//
// `expandInclude` is called by `Expansion.walkPlane` for each `include` entry of a level, building
// floor, or component body, after `repeat`/`when` are resolved: `inc` is the entry without them, `env`
// its environment, `path` its path (…, "include", i), and `stack` the components being expanded around
// it (empty for a level or floor). It returns the fragment to add: `nodes` as a table and the lists
// `edges`, `spaces`, `openings`, `fixtures`, `equipment`, with ids prefixed by `{as}_`, references
// rewritten, and coordinates transformed. Evaluation merges it into the including body (a node id
// already there is EVL-17 at `path`; lists are appended in include order). To evaluate the component
// body, call `x.walkPlane(body, componentEnv, ["components", name], [...stack, frame])`, which expands
// nested includes through this function again. `x.params` holds the document parameters (a library
// component must not see them); evaluate `component`, `as`, `at`, `rotation_deg`, `mirror`, and
// parameter values with `x.walk`.
// Until P3-2, a non-empty table or any include throws NotImplementedError.

import type { Env, Path } from "../expr/value.ts";
import type { DataMap } from "./data.ts";
import type { Library } from "./imports.ts";
import type { Source, SourceMap } from "./load.ts";
import { type Expansion, type IncludeStack, NotImplementedError } from "./seam.ts";

export interface Component {
  readonly def: SourceMap;
  readonly ns: string | undefined;
}
export type ComponentTable = ReadonlyMap<string, Component>;

export function buildComponentTable(components: Source | undefined, libraries: readonly Library[]): ComponentTable {
  const empty = components === undefined || components === null || (components instanceof Map && components.size === 0);
  if (empty && libraries.length === 0) return new Map();
  throw new NotImplementedError("components");
}

export function expandInclude(
  _inc: Source,
  _env: Env,
  _path: Path,
  _stack: IncludeStack,
  _table: ComponentTable,
  _x: Expansion,
): DataMap {
  throw new NotImplementedError("include");
}
