import { NODE_ID_TABLES } from "../data/lists.ts";
import type { Path } from "../expr/value.ts";
import model from "../generated/model.json" with { type: "json" };
import type { Source, SourceMap } from "./load.ts";
import { templateParts } from "./template.ts";

const TEXT_FIELDS: ReadonlySet<string> = new Set(model.text_fields);
const RANGE = /^\s*(.+?)\s*\.\.\s*(.+?)\s*$/;

// What a value sits under: a field name, the arguments of an include entry (its `params`), or nothing.
const ARGUMENTS: unique symbol = Symbol("include arguments");
export type Under = string | typeof ARGUMENTS | undefined;

export interface TableReading {
  readonly kind: "table";
  readonly table: SourceMap;
  readonly keysAreTemplates: boolean;
  readonly skipsExt: boolean;
  // Whether a repeat key holds the ranges of a repeat (SPEC 5.6) rather than a value under that name.
  readonly repeatIsRanges: boolean;
  readonly childKey: (k: string) => Under;
}

type Reading =
  | { readonly kind: "expression"; readonly source: string }
  | { readonly kind: "template"; readonly template: string }
  | TableReading
  | { readonly kind: "list"; readonly list: readonly Source[] }
  | { readonly kind: "scalar"; readonly value: Exclude<Source, string | SourceMap | Source[]> };

// SPEC 3.5: node ids and parameter names are not fields, so a value under one is read under no field and
// an id or a parameter named ext is not the ext field (5.1). Only an include entry's params holds
// parameter names (5.9); a params key anywhere else is the field it is.
const FIELDS = { keysAreTemplates: false, skipsExt: true, repeatIsRanges: true, childKey: (k: string): Under => k };
const INCLUDE_ENTRY = { ...FIELDS, childKey: (k: string): Under => (k === "params" ? ARGUMENTS : k) };
const NAMES = { keysAreTemplates: false, skipsExt: false, repeatIsRanges: false, childKey: (): Under => undefined };
const NODE_IDS = { ...NAMES, keysAreTemplates: true, repeatIsRanges: true };

export const keysAreNodeIds = (key: Under): boolean => typeof key === "string" && NODE_ID_TABLES.has(key);

export function readTable(table: SourceMap, key: Under): TableReading {
  const form = key === ARGUMENTS ? NAMES : key === "include" ? INCLUDE_ENTRY : keysAreNodeIds(key) ? NODE_IDS : FIELDS;
  return { kind: "table", table, ...form };
}

export function classify(value: Source, key: Under): Reading {
  if (value instanceof Map) return readTable(value, key);
  if (Array.isArray(value)) return { kind: "list", list: value };
  if (typeof value !== "string") return { kind: "scalar", value };
  if (value.startsWith("=") && !(typeof key === "string" && TEXT_FIELDS.has(key))) return { kind: "expression", source: value.slice(1) };
  return { kind: "template", template: value };
}

export function rangeEnds(range: Source): readonly [string, string] | undefined {
  const m = typeof range === "string" ? RANGE.exec(range) : null;
  return m === null ? undefined : [m[1]!, m[2]!];
}

interface Found {
  readonly path: Path;
  readonly source: string;
}

// Every expression the walk would evaluate in `node` (SPEC 5.3, 5.4, 5.6), at the path the walk
// evaluates it at: `=` values outside text fields, the `{...}` parts of templates, the keys of node id
// tables, and both ends of repeat ranges.
export function* expressionsIn(node: Source, key: Under, path: Path = []): Generator<Found> {
  const r = classify(node, key);
  switch (r.kind) {
    case "table":
      for (const [k, v] of r.table) {
        if (typeof k !== "string") {
          yield* expressionsIn(v, undefined, [...path, String(k)]);
          continue;
        }
        const at = [...path, k];
        if (k === "ext" && r.skipsExt) continue;
        if (r.keysAreTemplates) yield* templateExpressions(k, at);
        if (k === "repeat" && r.repeatIsRanges) yield* rangeExpressions(v, at);
        else if (k === "cases") yield* casesExpressions(v, key, at);
        else yield* expressionsIn(v, r.childKey(k), at);
      }
      return;
    case "list":
      for (const [i, x] of r.list.entries()) yield* expressionsIn(x, key, [...path, i]);
      return;
    case "expression":
      yield { path, source: r.source };
      return;
    case "template":
      yield* templateExpressions(r.template, path);
      return;
    case "scalar":
      return;
  }
}

// SPEC 5.7: the chosen branch stands in place of the table, so the walk reads it under the same field.
function* casesExpressions(list: Source, key: Under, path: Path): Generator<Found> {
  for (const [i, c] of (Array.isArray(list) ? list : []).entries()) {
    if (!(c instanceof Map)) continue;
    for (const [k, v] of c) {
      const under = k === "then" || k === "else" ? key : typeof k === "string" ? k : undefined;
      yield* expressionsIn(v, under, [...path, i, String(k)]);
    }
  }
}

// The walk evaluates every end and every listed value of a repeat at the path of the repeat itself.
function* rangeExpressions(repeat: Source, path: Path): Generator<Found> {
  for (const entry of Array.isArray(repeat) ? repeat : [repeat]) {
    if (!(entry instanceof Map)) continue;
    for (const range of entry.values()) {
      const ends = rangeEnds(range);
      if (ends !== undefined) for (const source of ends) yield { path, source };
      else for (const x of Array.isArray(range) ? range : [range]) yield* expressionsIn(x, undefined, path);
    }
  }
}

function* templateExpressions(template: string, path: Path): Generator<Found> {
  for (const part of templateParts(template)) if (part.kind === "expression") yield { path, source: part.source };
}
