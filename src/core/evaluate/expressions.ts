import model from "../generated/model.json" with { type: "json" };
import type { Source } from "./load.ts";

export const TEXT_FIELDS: ReadonlySet<string> = new Set(model.text_fields);
export const KEY_TEMPLATE_FIELDS: ReadonlySet<string> = new Set(["nodes", "heights"]);
export const RANGE = /^\s*(.+?)\s*\.\.\s*(.+?)\s*$/;

// Every expression the walk would evaluate in `node` (SPEC 5.3, 5.4, 5.6): `=` values outside text
// fields, the `{...}` parts of templates, keys only under the fields whose keys the walk expands, and
// both ends of repeat ranges. The `ext` field is not evaluated (5.1). As in the walk, a node id or a
// repeat variable is not a field (3.5), so a node named ext is evaluated.
export function* expressionsIn(node: Source, key: string | undefined): Generator<string> {
  if (node instanceof Map) {
    const idTable = key !== undefined && KEY_TEMPLATE_FIELDS.has(key);
    for (const [k, v] of node) {
      if (k === "ext" && !idTable) continue;
      if (typeof k === "string" && idTable) yield* templateParts(k);
      if (k === "repeat") yield* rangeExpressions(v);
      else if (k === "cases") yield* casesExpressions(v, key);
      else yield* expressionsIn(v, typeof k === "string" && !idTable ? k : undefined);
    }
  } else if (Array.isArray(node)) {
    for (const x of node) yield* expressionsIn(x, key);
  } else if (typeof node === "string") {
    if (node.startsWith("=") && !(key !== undefined && TEXT_FIELDS.has(key))) yield node.slice(1);
    else yield* templateParts(node);
  }
}

// SPEC 5.7: the chosen branch stands in place of the table, so the walk reads it under the same field.
function* casesExpressions(list: Source, key: string | undefined): Generator<string> {
  for (const c of Array.isArray(list) ? list : []) {
    if (!(c instanceof Map)) continue;
    for (const [k, v] of c) yield* expressionsIn(v, k === "then" || k === "else" ? key : typeof k === "string" ? k : undefined);
  }
}

function* rangeExpressions(repeat: Source): Generator<string> {
  for (const entry of Array.isArray(repeat) ? repeat : [repeat]) {
    if (!(entry instanceof Map)) continue;
    for (const range of entry.values()) {
      const m = typeof range === "string" ? RANGE.exec(range) : null;
      if (m !== null) yield* [m[1]!, m[2]!];
      else yield* expressionsIn(range, undefined);
    }
  }
}

function* templateParts(s: string): Generator<string> {
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith("{{", i) || s.startsWith("}}", i)) {
      i++;
    } else if (s[i] === "{") {
      const j = s.indexOf("}", i);
      if (j < 0) return;
      const inner = s.slice(i + 1, j);
      const colon = inner.lastIndexOf(":");
      yield colon < 0 ? inner : inner.slice(0, colon);
      i = j;
    }
  }
}
