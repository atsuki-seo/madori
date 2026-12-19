import { NODE_ID_TABLES } from "../data/lists.ts";
import type { Path } from "../expr/value.ts";
import model from "../generated/model.json" with { type: "json" };
import type { Source, SourceMap } from "./load.ts";

const TEXT_FIELDS: ReadonlySet<string> = new Set(model.text_fields);
const RANGE = /^\s*(.+?)\s*\.\.\s*(.+?)\s*$/;

export interface TableReading {
  readonly kind: "table";
  readonly table: SourceMap;
  readonly keysAreTemplates: boolean;
  readonly skipsExt: boolean;
  readonly childKey: (k: string) => string | undefined;
}

type Reading =
  | { readonly kind: "expression"; readonly source: string }
  | { readonly kind: "template"; readonly template: string }
  | TableReading
  | { readonly kind: "list"; readonly list: readonly Source[] }
  | { readonly kind: "scalar"; readonly value: Exclude<Source, string | SourceMap | Source[]> };

// SPEC 3.5: node ids and parameter names are not fields, so a value under one is read under no field and
// an id or a parameter named ext is not the ext field (5.1).
const FIELDS = { keysAreTemplates: false, skipsExt: true, childKey: (k: string) => k };
const NAMES = { keysAreTemplates: false, skipsExt: false, childKey: () => undefined };
const NODE_IDS = { ...NAMES, keysAreTemplates: true };

export function readTable(table: SourceMap, key: string | undefined): TableReading {
  const form = key === undefined ? FIELDS : NODE_ID_TABLES.has(key) ? NODE_IDS : key === "params" ? NAMES : FIELDS;
  return { kind: "table", table, ...form };
}

export function classify(value: Source, key: string | undefined): Reading {
  if (value instanceof Map) return readTable(value, key);
  if (Array.isArray(value)) return { kind: "list", list: value };
  if (typeof value !== "string") return { kind: "scalar", value };
  if (value.startsWith("=") && !(key !== undefined && TEXT_FIELDS.has(key))) return { kind: "expression", source: value.slice(1) };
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
export function* expressionsIn(node: Source, key: string | undefined, path: Path = []): Generator<Found> {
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
        if (r.keysAreTemplates) yield* templateParts(k, at);
        if (k === "repeat") yield* rangeExpressions(v, at);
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
      yield* templateParts(r.template, path);
      return;
    case "scalar":
      return;
  }
}

// SPEC 5.7: the chosen branch stands in place of the table, so the walk reads it under the same field.
function* casesExpressions(list: Source, key: string | undefined, path: Path): Generator<Found> {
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

function* templateParts(s: string, path: Path): Generator<Found> {
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith("{{", i) || s.startsWith("}}", i)) {
      i++;
    } else if (s[i] === "{") {
      const j = s.indexOf("}", i);
      if (j < 0) return;
      const inner = s.slice(i + 1, j);
      const colon = inner.lastIndexOf(":");
      yield { path, source: colon < 0 ? inner : inner.slice(0, colon) };
      i = j;
    }
  }
}
