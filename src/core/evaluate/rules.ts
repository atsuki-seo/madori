import { buildDocument } from "../build/index.ts";
import type { UnitOutput } from "../build/unit.ts";
import { type Data, type DataMap, isDataMap, type MutableDataMap, put } from "../data/index.ts";
import { ev } from "../expr/eval.ts";
import { type Ast, parseExpr } from "../expr/parser.ts";
import { type Env, EvalError, type Path, show, type ValueMap } from "../expr/value.ts";
import model from "../generated/model.json" with { type: "json" };
import { Rational } from "../num/rational.ts";
import { buildModel } from "../validate/model.ts";
import type { Source, SourceMap } from "./load.ts";
import type { Expansion } from "./seam.ts";
import { KEY_TEMPLATE_FIELDS, RANGE } from "./walk.ts";

// SPEC 5.11: each fact a condition may read, and the kinds of elements its computation uses.
const FACT_DEPS: ReadonlyMap<string, readonly string[]> = new Map([
  ["unit.corner", ["nodes", "edges", "spaces", "placement"]],
  ["unit.top_floor", ["levels", "placement"]],
  ["unit.floor", ["levels", "placement"]],
  ["unit.facing", ["nodes", "edges", "spaces", "openings"]],
  ["unit.floor_area_mm2", ["nodes", "edges", "spaces"]],
  ["unit.layout", ["nodes", "edges", "spaces"]],
  ["unit.room_number", []],
  ["unit.mirror", []],
  ["unit.type", []],
  ["building.floors_above", []],
  ["building.kind", []],
]);
const FACT_SCOPES = new Set(["unit", "building"]);
const RULE_WRITES = ["openings", "fixtures", "equipment"] as const;
const RULE_KEYS = new Set(["id", "when", "add"]);
const ID = /^[a-z][a-z0-9_]*$/;
const TEXT_FIELDS = new Set(model.text_fields);
const NOT_IN_SPEC = "a restriction of this implementation that SPEC does not set";

interface Rule {
  readonly id: string;
  readonly index: number;
  readonly when: Ast;
  readonly add: readonly SourceMap[];
}

interface RulesOutcome {
  readonly doc: DataMap;
  readonly applied: ReadonlyMap<string, readonly string[]> | undefined;
}

export function applyRules(doc: DataMap, source: Source | undefined, x: Expansion): RulesOutcome {
  if (source === undefined || source === null || (Array.isArray(source) && source.length === 0)) {
    return { doc, applied: undefined };
  }
  const rules = parseRules(source);

  const built = buildDocument(doc);
  if (!built.ok) {
    const first = built.items.slice(0, 3).map((i) => i.code).join(", ");
    throw new EvalError("EVL-16", ["rules"], `the document without rules does not pass validation (${first})`);
  }
  const facts = new Map(built.result.units.map((u) => [u.unit, unitFacts(u)]));

  const applied = new Map<string, string[]>(rules.map((r) => [r.id, []]));
  const buildings = (Array.isArray(doc.buildings) ? doc.buildings : []) as readonly DataMap[];
  // SPEC 3.2: a created type id is in the document scope, so it may not be any id written there.
  const written = new Set(buildModel(doc).ids.entries.map((e) => e.id));
  // Each created id and the original type and rules it is made from. SPEC 5.11 makes one type per
  // pair, so two pairs that join to one id would share a type (the reference keys types by the pair).
  const madeFrom = new Map<string, string>();
  const out = buildings.map((b) => {
    const types = new Map((b.unit_types as readonly DataMap[]).map((t) => [t.id as string, t]));
    const created = new Map<string, DataMap>();
    const split = new Set<string>();
    const building: ValueMap = {
      floors_above: typeof b.floors_above === "bigint" ? Rational.of(b.floors_above) : null,
      kind: (b.kind as string | undefined) ?? null,
    };
    const units = (b.units as readonly DataMap[]).map((u) => {
      const env: Env = { ...x.params, unit: facts.get(u.id as string)!, building };
      const hits = rules.filter((r) => holds(r, env));
      if (hits.length === 0) return u;
      for (const r of hits) applied.get(r.id)!.push(u.id as string);
      const original = u.type as string;
      const id = [original, ...hits.map((r) => r.id)].join("__");
      if (written.has(id)) {
        throw new EvalError("EVL-12", ["rules"], `"${id}" is the id of a unit type rules create; ids containing __ are the evaluator's`);
      }
      const from = JSON.stringify([original, ...hits.map((r) => r.id)]);
      if ((madeFrom.get(id) ?? from) !== from) {
        throw new EvalError("EVL-12", ["rules"], `rules create unit type "${id}" from two different types and sets of rules`);
      }
      madeFrom.set(id, from);
      if (!created.has(id)) created.set(id, derivedType(types.get(original)!, id, hits, x));
      split.add(original);
      return { ...u, type: id };
    });
    const used = new Set(units.map((u) => u.type as string));
    const kept = (b.unit_types as readonly DataMap[]).filter((t) => used.has(t.id as string) || !split.has(t.id as string));
    return { ...b, units, unit_types: [...kept, ...created.values()] };
  });

  const result: MutableDataMap = { ...doc };
  if (Array.isArray(doc.buildings)) put(result, "buildings", out);
  return { doc: result, applied };
}

function parseRules(source: Source): Rule[] {
  if (!Array.isArray(source)) throw new EvalError("EVL-12", ["rules"], "rules is a list");
  const seen = new Set<string>();
  return source.map((r, i) => {
    const at: Path = ["rules", i];
    const keys = r instanceof Map ? [...r.keys()] : [];
    const id = r instanceof Map ? r.get("id") : undefined;
    if (
      !(r instanceof Map) ||
      keys.length !== RULE_KEYS.size ||
      !keys.every((k) => typeof k === "string" && RULE_KEYS.has(k)) ||
      typeof id !== "string" ||
      !ID.test(id)
    ) {
      throw new EvalError("EVL-12", at, "a rule is {id, when, add}, and its id starts with a lowercase letter");
    }
    // Created type ids join rule ids with __ (SPEC 5.11), so only ids without __, each used once, give
    // distinct sets of rules distinct ids. SPEC sets neither.
    if (id.includes("__")) throw new EvalError("EVL-12", at, `rule id "${id}" contains __ (${NOT_IN_SPEC})`);
    if (seen.has(id)) throw new EvalError("EVL-12", at, `rule id "${id}" is the id of an earlier rule (${NOT_IN_SPEC})`);
    seen.add(id);
    const whenSrc = r.get("when");
    if (typeof whenSrc !== "string" || !whenSrc.startsWith("=")) {
      throw new EvalError("EVL-12", [...at, "when"], "a rule's when is an expression (starting with =)");
    }
    const when = parseExpr(whenSrc.slice(1), [...at, "when"]);
    const used = namesIn(when, new Set());
    const reads = new Set<string>();
    for (const n of used) {
      const deps = FACT_DEPS.get(n);
      if (deps === undefined && FACT_SCOPES.has(n.split(".")[0]!)) {
        throw new EvalError("EVL-02", [...at, "when"], `"${n}" is not a fact a rule condition can read`);
      }
      for (const d of deps ?? []) reads.add(d);
    }
    const add = r.get("add");
    if (!Array.isArray(add)) throw new EvalError("EVL-12", at, "a rule's add is a list");
    return { id, index: i, when, add: add.map((a, j) => checkAddition(a, [...at, "add", j], reads, used)) };
  });
}

function checkAddition(a: Source, at: Path, reads: ReadonlySet<string>, used: ReadonlySet<string>): SourceMap {
  const writes = a instanceof Map ? [...a.keys()].filter((k) => k !== "level") : [];
  if (!(a instanceof Map) || !a.has("level") || writes.some((k) => !(RULE_WRITES as readonly unknown[]).includes(k))) {
    throw new EvalError("EVL-12", at, `a rule adds only ${RULE_WRITES.join(", ")}, and names a level`);
  }
  const clash = writes.filter((k) => reads.has(k as string));
  if (clash.length > 0) {
    throw new EvalError(
      "EVL-10",
      at.slice(0, 2),
      `the rule adds ${clash.join(", ")}, which the facts its condition reads (${[...used].join(", ")}) are computed from`,
    );
  }
  for (const src of expressionsIn(a, undefined)) {
    let ast: Ast;
    try {
      ast = parseExpr(src, at);
    } catch {
      continue;
    }
    if ([...namesIn(ast, new Set())].some((n) => FACT_SCOPES.has(n.split(".")[0]!))) {
      throw new EvalError("EVL-13", at, "content a rule adds can read parameters only, not unit or building");
    }
  }
  return a;
}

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

function namesIn(ast: Ast, acc: Set<string>): Set<string> {
  switch (ast.k) {
    case "name":
      acc.add(ast.parts.join("."));
      break;
    case "neg":
    case "not":
      namesIn(ast.arg, acc);
      break;
    case "and":
    case "or":
    case "bin":
    case "cmp":
      namesIn(ast.left, acc);
      namesIn(ast.right, acc);
      break;
    case "call":
      for (const a of ast.args) namesIn(a, acc);
      break;
    case "lit":
      break;
  }
  return acc;
}

function holds(r: Rule, env: Env): boolean {
  const at: Path = ["rules", r.index, "when"];
  const v = ev(r.when, env, at);
  if (v === null) throw new EvalError("EVL-15", at, "the rule condition is unknown (null)");
  if (typeof v !== "boolean") throw new EvalError("EVL-03", at, `the rule condition must be a boolean, got ${show(v)}`);
  return v;
}

function unitFacts(u: UnitOutput): ValueMap {
  const first = u.floors.storeys[0];
  return {
    corner: u.corner.value,
    top_floor: u.floors.top_floor,
    floor: first === undefined ? null : Rational.of(BigInt(first.number)),
    facing: u.facing?.dir8 ?? null,
    floor_area_mm2: Rational.of(BigInt(u.area.floor_area_mm2)),
    layout: u.layout.code,
    room_number: u.room_number,
    mirror: u.mirror,
    type: u.type,
  };
}

function derivedType(original: DataMap, id: string, hits: readonly Rule[], x: Expansion): DataMap {
  const levels = (original.levels as readonly DataMap[]).map((lv) => ({ ...lv }) as MutableDataMap);
  for (const r of hits) {
    r.add.forEach((a, j) => {
      const at: Path = ["rules", r.index, "add", j];
      const add = x.walk(a, x.params, at, undefined);
      if (!isDataMap(add)) throw new EvalError("EVL-12", at, "an addition is a table");
      const lv = levels.find((l) => l.id === add.level);
      if (lv === undefined) throw new EvalError("EVL-02", [...at, "level"], `level "${String(add.level)}" does not exist`);
      // The reference gives the level every list rules can add to, even an empty one (spec is silent).
      for (const k of RULE_WRITES) {
        const extra = add[k] ?? [];
        if (!Array.isArray(extra)) throw new EvalError("EVL-12", [...at, k], `${k} is a list`);
        put(lv, k, [...((lv[k] as readonly Data[] | undefined) ?? []), ...extra]);
      }
    });
  }
  const out: MutableDataMap = { ...original };
  put(out, "id", id);
  put(out, "levels", levels);
  return out;
}
