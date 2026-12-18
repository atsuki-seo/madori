import { evalExpr, toJson } from "../expr/eval.ts";
import { type Env, EvalError, type Path, type Value } from "../expr/value.ts";
import { Rational } from "../num/rational.ts";
import model from "../generated/model.json" with { type: "json" };
import { type ComponentTable, expandInclude } from "./components.ts";
import { type Data, type DataMap, dataToValue, isDataMap, type MutableDataMap, put } from "./data.ts";
import { type Source, type SourceMap, sourceNumber, sourceToData } from "./load.ts";
import { NAME, RESERVED_NAMES } from "./params.ts";
import type { Expansion, IncludeStack } from "./seam.ts";
import { render } from "./template.ts";

const MAX_ITEMS = 100_000;
const TEXT_FIELDS = new Set(model.text_fields);
const KEY_TEMPLATE_FIELDS = new Set(["nodes", "heights"]);
const TOP_LEVEL_ONLY = new Set(["params", "components", "imports", "rules"]);
const PLANE_LISTS = ["edges", "spaces", "openings", "fixtures", "equipment"] as const;
const RANGE = /^\s*(.+?)\s*\.\.\s*(.+?)\s*$/;

interface RepeatVar {
  readonly name: string;
  readonly range: Source;
}

type Item = readonly [node: Source, env: Env, path: Path];

export class Expander implements Expansion {
  private count = 0;

  constructor(
    readonly params: Env,
    private readonly components: ComponentTable,
  ) {}

  walk(node: Source, env: Env, path: Path, key: string | undefined): Data {
    if (node instanceof Map) return this.walkMap(node, env, path, key, false);
    if (Array.isArray(node)) {
      const out: Data[] = [];
      for (const [x, e, p] of this.items(node, env, path)) out.push(this.walk(x, e, p, key));
      return out;
    }
    if (typeof node === "string") {
      if (key !== undefined && TEXT_FIELDS.has(key)) return render(node, env, path);
      if (node.startsWith("=")) return toJson(evalExpr(node.slice(1), env, path), path);
      return render(node, env, path);
    }
    if (typeof node === "bigint" || typeof node === "number") return sourceNumber(node, path);
    return node;
  }

  walkPlane(node: SourceMap, env: Env, path: Path, stack: IncludeStack): DataMap {
    const includes = node.get("include") ?? [];
    const body = new Map([...node].filter(([k]) => k !== "include"));
    const walked = this.walkMap(body, env, path, undefined, true);
    if (!isDataMap(walked)) throw new EvalError("EVL-12", path, "a level, building floor, or component body is a table");
    const out = walked as MutableDataMap;
    if (Array.isArray(out.nodes)) put(out, "nodes", nodesFromList(out.nodes, [...path, "nodes"]));
    if (!Array.isArray(includes)) throw new EvalError("EVL-12", [...path, "include"], "include is a list");
    for (const [inc, e, p] of this.items(includes, env, [...path, "include"])) {
      const fragment = expandInclude(inc, e, p, stack, this.components, this);
      mergeFragment(out, fragment, p);
    }
    return out;
  }

  private walkMap(node: SourceMap, env: Env, path: Path, key: string | undefined, plane: boolean): Data {
    if (node.has("cases")) {
      if (node.size !== 1) throw new EvalError("EVL-12", path, "cases stands alone in its table");
      return this.cases(node.get("cases")!, env, path, key);
    }
    for (const k of node.keys()) {
      if (k === "repeat" || k === "when") {
        throw new EvalError("EVL-12", [...path, k], `${k} is allowed only on an array element`);
      }
      if (k === "include" && !plane) {
        throw new EvalError("EVL-12", [...path, k], "include is allowed only in a level, building floor, or component body");
      }
      if (typeof k === "string" && TOP_LEVEL_ONLY.has(k) && path.length > 0) {
        throw new EvalError("EVL-12", [...path, k], `${k} is allowed only at the top of the document`);
      }
    }
    const out: MutableDataMap = {};
    for (const [k, v] of node) {
      if (typeof k !== "string") throw new EvalError("EVL-12", path, `key ${String(k)} is not a string`);
      if (k === "ext") {
        put(out, k, sourceToData(v, [...path, k]));
        continue;
      }
      const name = key !== undefined && KEY_TEMPLATE_FIELDS.has(key) ? render(k, env, [...path, k]) : k;
      if ((k === "levels" || k === "floors") && Array.isArray(v)) {
        const planes: Data[] = [];
        for (const [x, e, p] of this.items(v, env, [...path, k])) {
          planes.push(x instanceof Map ? this.walkPlane(x, e, p, []) : this.walk(x, e, p, k));
        }
        put(out, name, planes);
        continue;
      }
      put(out, name, this.walk(v, env, [...path, k], k));
    }
    return out;
  }

  private cases(list: Source, env: Env, path: Path, key: string | undefined): Data {
    const isElse = (c: Source | undefined) => c instanceof Map && c.has("else");
    if (!Array.isArray(list) || list.length === 0 || !isElse(list.at(-1)) || list.slice(0, -1).some(isElse)) {
      throw new EvalError("EVL-05", path, "cases lists {when, then} entries and ends with exactly one {else}");
    }
    const last = list.length - 1;
    for (let i = 0; i < last; i++) {
      const c = list[i];
      const at = [...path, "cases", i];
      if (!(c instanceof Map) || c.size !== 2 || !c.has("when") || !c.has("then")) {
        throw new EvalError("EVL-05", at, "each cases entry is {when, then}");
      }
      const w = this.walk(c.get("when")!, env, [...at, "when"], "when");
      if (typeof w !== "boolean") throw new EvalError("EVL-03", [...at, "when"], "when must be a boolean");
      if (w) return this.walk(c.get("then")!, env, [...at, "then"], key);
    }
    return this.walk((list[last] as SourceMap).get("else")!, env, [...path, "cases", last, "else"], key);
  }

  private *items(list: readonly Source[], env: Env, path: Path): Generator<Item> {
    for (let i = 0; i < list.length; i++) {
      const item = list[i]!;
      if (!(item instanceof Map) || !(item.has("repeat") || item.has("when"))) {
        yield [item, env, [...path, i]];
        continue;
      }
      const body = new Map([...item].filter(([k]) => k !== "repeat" && k !== "when"));
      const repeatPath = [...path, i, "repeat"];
      const envs = item.has("repeat") ? this.combinations(repeatVars(item.get("repeat")!, repeatPath), 0, env, repeatPath) : [env];
      let produced = 0;
      for (const e of envs) {
        if (item.has("when")) {
          const c = this.walk(item.get("when")!, e, [...path, i, "when"], "when");
          if (typeof c !== "boolean") throw new EvalError("EVL-03", [...path, i, "when"], "when must be a boolean");
          if (!c) continue;
        }
        produced++;
        this.count++;
        // Elements are counted after `when` (SPEC 5.6). Where one repeat alone passes the limit, the
        // reference reports it at that repeat, so the error carries that path (S92).
        if (produced > MAX_ITEMS) {
          throw new EvalError("EVL-06", repeatPath, `the repeat expands to more than ${MAX_ITEMS} elements`);
        }
        if (this.count > MAX_ITEMS) {
          throw new EvalError("EVL-06", path, `the document expands to more than ${MAX_ITEMS} elements`);
        }
        yield [body, e, [...path, i]];
      }
    }
  }

  private *combinations(vars: readonly RepeatVar[], i: number, env: Env, path: Path): Generator<Env> {
    const v = vars[i];
    if (v === undefined) {
      yield env;
      return;
    }
    for (const x of this.rangeValues(v, env, path)) yield* this.combinations(vars, i + 1, { ...env, [v.name]: x }, path);
  }

  private *rangeValues({ name, range }: RepeatVar, env: Env, path: Path): Generator<Value> {
    if (Array.isArray(range)) {
      const values = range.map((x) => dataToValue(this.walk(x, env, path, name)));
      yield* values;
      return;
    }
    const m = typeof range === "string" ? RANGE.exec(range) : null;
    if (m === null) throw new EvalError("EVL-06", path, `range ${String(range)} is written "start..end" or as a list of values`);
    const lo = evalExpr(m[1]!, env, path);
    const hi = evalExpr(m[2]!, env, path);
    if (!(lo instanceof Rational && hi instanceof Rational && lo.isInteger() && hi.isInteger())) {
      throw new EvalError("EVL-06", path, `both ends of range "${range}" must be integers`);
    }
    for (let n = lo.num; n <= hi.num; n++) yield Rational.of(n);
  }
}

function repeatVars(repeat: Source, path: Path): RepeatVar[] {
  const entries = Array.isArray(repeat) ? repeat : [repeat];
  return entries.map((entry) => {
    if (!(entry instanceof Map) || entry.size !== 1) {
      throw new EvalError("EVL-12", path, "repeat is {variable: range} or a list of them, one variable each");
    }
    const [name, range] = [...entry][0]!;
    if (typeof name !== "string") throw new EvalError("EVL-12", path, `repeat variable ${String(name)} is not a string`);
    if (RESERVED_NAMES.has(name) || !NAME.test(name)) {
      throw new EvalError("EVL-12", path, `repeat variable "${name}" is not allowed`);
    }
    return { name, range: range! };
  });
}

function nodesFromList(list: readonly Data[], path: Path): DataMap {
  const out: MutableDataMap = {};
  for (const n of list) {
    if (!isDataMap(n) || Object.keys(n).length !== 2 || !Object.hasOwn(n, "id") || !Object.hasOwn(n, "at")) {
      throw new EvalError("EVL-12", path, "each node in the array form is {id, at}");
    }
    const id = n.id;
    if (typeof id !== "string") throw new EvalError("EVL-12", path, "a node id is a string");
    if (Object.hasOwn(out, id)) throw new EvalError("EVL-17", path, `node id "${id}" appears twice`);
    put(out, id, n.at!);
  }
  return out;
}

function mergeFragment(out: MutableDataMap, fragment: DataMap, path: Path): void {
  if (isDataMap(fragment.nodes) && Object.keys(fragment.nodes).length > 0) {
    if (!Object.hasOwn(out, "nodes")) put(out, "nodes", {});
    const nodes = out.nodes;
    if (!isDataMap(nodes)) throw new EvalError("EVL-12", path, "nodes is a table");
    for (const [k, v] of Object.entries(fragment.nodes)) {
      if (Object.hasOwn(nodes, k)) throw new EvalError("EVL-17", path, `included node id "${k}" is already used`);
      put(nodes as MutableDataMap, k, v);
    }
  }
  for (const k of PLANE_LISTS) {
    const add = fragment[k];
    if (!Array.isArray(add) || add.length === 0) continue;
    const have = Object.hasOwn(out, k) ? out[k] : [];
    if (!Array.isArray(have)) throw new EvalError("EVL-12", path, `${k} is a list`);
    put(out, k, [...have, ...add]);
  }
}
