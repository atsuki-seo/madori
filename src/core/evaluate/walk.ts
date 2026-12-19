import { ev, evalExpr, toJson } from "../expr/eval.ts";
import { BEYOND_SPEC, LIMITS } from "../expr/limits.ts";
import { type Ast, parseExpr } from "../expr/parser.ts";
import { type Env, EvalError, type Path, type Value } from "../expr/value.ts";
import { Rational } from "../num/rational.ts";
import model from "../generated/model.json" with { type: "json" };
import { type ComponentTable, expandInclude } from "./components.ts";
import { type Data, type DataMap, dataToValue, isDataMap, type MutableDataMap, put } from "./data.ts";
import { type Source, type SourceMap, sourceNumber, sourceToData } from "./load.ts";
import { NAME, RESERVED_NAMES } from "./params.ts";
import type { Expansion, IncludeStack } from "./seam.ts";
import { render } from "./template.ts";

const TEXT_FIELDS = new Set(model.text_fields);
export const KEY_TEMPLATE_FIELDS: ReadonlySet<string> = new Set(["nodes", "heights"]);
const TOP_LEVEL_ONLY = new Set(["params", "components", "imports", "rules"]);
const PLANE_LISTS = ["edges", "spaces", "openings", "fixtures", "equipment"] as const;
export const RANGE = /^\s*(.+?)\s*\.\.\s*(.+?)\s*$/;

interface RepeatVar {
  readonly name: string;
  readonly range: Source;
}

type Item = readonly [node: Source, env: Env, path: Path];

export class Expander implements Expansion {
  private count = 0;
  private readonly included = new WeakSet<readonly Source[] | SourceMap>();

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
    const [plane, at] = this.resolve(node, env, path);
    if (!(plane instanceof Map)) {
      this.walk(plane, env, at, undefined);
      throw new EvalError("EVL-12", path, "a level, building floor, or component body is a table");
    }
    const body = new Map([...plane].filter(([k]) => k !== "include"));
    if (stack.length > 0) {
      this.markIncluded(plane.get("include"));
      for (const k of ["nodes", ...PLANE_LISTS]) this.markIncluded(body.get(k));
    }
    const walked = this.walkMap(body, env, at, undefined, true);
    if (!isDataMap(walked)) throw new EvalError("EVL-12", path, "a level, building floor, or component body is a table");
    const out = walked as MutableDataMap;
    if (Array.isArray(out.nodes)) put(out, "nodes", nodesFromList(out.nodes, [...at, "nodes"]));
    const [includes, includesAt] = this.resolve(plane.get("include") ?? [], env, [...at, "include"]);
    if (!Array.isArray(includes)) throw new EvalError("EVL-12", includesAt, "include is a list");
    for (const [item, e, itemAt] of this.items(includes, env, includesAt)) {
      const [inc, p] = this.resolve(item, e, itemAt);
      for (const k of ["repeat", "when"]) {
        if (inc instanceof Map && inc.has(k)) throw new EvalError("EVL-12", [...p, k], `${k} is allowed only on an array element`);
      }
      mergeFragment(out, expandInclude(inc, e, p, stack, this.components, this), p);
    }
    return out;
  }

  // SPEC 5.6 limits the elements a document expands to, and each include makes its component's elements
  // anew. Each element counts once, where it is made: one made by repeat or when in items, as before; one
  // written in an included body's collections or its include list in items too, or here for a node of
  // the table form. Include entries count so that doubling includes of empty bodies stop too.
  private markIncluded(v: Source | undefined): void {
    if (Array.isArray(v)) this.included.add(v);
    else if (v instanceof Map && !v.has("cases")) this.included.add(v);
    else if (v instanceof Map && Array.isArray(v.get("cases"))) {
      for (const c of v.get("cases") as Source[]) {
        if (c instanceof Map) for (const branch of ["then", "else"]) this.markIncluded(c.get(branch));
      }
    }
  }

  private countElements(n: number, path: Path): void {
    this.count += n;
    if (this.count > LIMITS.elements) {
      throw new EvalError("EVL-06", path, `the document expands to more than ${LIMITS.elements} elements`);
    }
  }

  private walkMap(node: SourceMap, env: Env, path: Path, key: string | undefined, plane: boolean): Data {
    if (node.has("cases")) {
      const [branch, at] = this.resolve(node, env, path);
      return this.walk(branch, env, at, key);
    }
    if (this.included.has(node)) this.countElements(node.size, path);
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
    // The keys of node and height tables are node ids, not fields (SPEC 3.5), so their values are walked
    // under no field, a node named ext is not the ext field (5.1), and a template can make two node ids
    // equal (EVL-17).
    const idTable = key !== undefined && KEY_TEMPLATE_FIELDS.has(key);
    const out: MutableDataMap = {};
    for (const [k, v] of node) {
      if (typeof k !== "string") throw new EvalError("EVL-12", path, `key ${String(k)} is not a string`);
      if (k === "ext" && !idTable) {
        put(out, k, sourceToData(v, [...path, k]));
        continue;
      }
      if (idTable) {
        const id = render(k, env, [...path, k]);
        if (Object.hasOwn(out, id)) throw new EvalError("EVL-17", path, `node id "${id}" appears twice in ${key}`);
        put(out, id, this.walk(v, env, [...path, k], undefined));
        continue;
      }
      if (k === "levels" || k === "floors") {
        const [list, at] = this.resolve(v, env, [...path, k]);
        if (!Array.isArray(list)) {
          put(out, k, this.walk(list, env, at, k));
          continue;
        }
        const planes: Data[] = [];
        for (const [x, e, p] of this.items(list, env, at)) {
          planes.push(x instanceof Map ? this.walkPlane(x, e, p, []) : this.walk(x, e, p, k));
        }
        put(out, k, planes);
        continue;
      }
      put(out, k, this.walk(v, env, [...path, k], k));
    }
    return out;
  }

  // SPEC 6.2 step 4: a table of cases alone is the branch it chooses before anything else reads it, so a
  // level, a level list, or an include written as cases expands the include of the branch chosen.
  private resolve(node: Source, env: Env, path: Path): [Source, Path] {
    let [cur, at] = [node, path];
    while (cur instanceof Map && cur.has("cases")) {
      if (cur.size !== 1) throw new EvalError("EVL-12", at, "cases stands alone in its table");
      [cur, at] = this.choose(cur.get("cases")!, env, at);
    }
    return [cur, at];
  }

  private choose(list: Source, env: Env, path: Path): [Source, Path] {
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
      if (w) return [c.get("then")!, [...at, "then"]];
    }
    return [(list[last] as SourceMap).get("else")!, [...path, "cases", last, "else"]];
  }

  private *items(list: readonly Source[], env: Env, path: Path): Generator<Item> {
    for (let i = 0; i < list.length; i++) {
      const item = list[i]!;
      if (!(item instanceof Map) || !(item.has("repeat") || item.has("when"))) {
        if (this.included.has(list)) this.countElements(1, path);
        yield [item, env, [...path, i]];
        continue;
      }
      const body = new Map([...item].filter(([k]) => k !== "repeat" && k !== "when"));
      const repeatPath = [...path, i, "repeat"];
      const envs = item.has("repeat") ? this.combinations(repeatVars(item.get("repeat")!, repeatPath), env, repeatPath) : [env];
      let produced = 0;
      for (const e of envs) {
        if (item.has("when")) {
          const c = this.walk(item.get("when")!, e, [...path, i, "when"], "when");
          if (typeof c !== "boolean") throw new EvalError("EVL-03", [...path, i, "when"], "when must be a boolean");
          if (!c) continue;
        }
        produced++;
        // Elements are counted after `when` (SPEC 5.6). Where one repeat alone passes the limit, the
        // reference reports it at that repeat, so the error carries that path (S92).
        if (produced > LIMITS.elements) {
          throw new EvalError("EVL-06", repeatPath, `the repeat expands to more than ${LIMITS.elements} elements`);
        }
        this.countElements(1, path);
        yield [body, e, [...path, i]];
      }
    }
  }

  // The first variable is the outer loop (SPEC 5.6). The loops are an explicit stack over one
  // environment that each loop binds and unbinds, so a repeat with thousands of variables neither
  // overflows the call stack nor holds an environment per variable. A range is evaluated when its loop
  // starts, under the variables outside it.
  private *combinations(vars: readonly RepeatVar[], env: Env, path: Path): Generator<Env> {
    if (vars.length === 0) {
      yield env;
      return;
    }
    const cur: { [key: string]: Value } = { ...env };
    const outer: (readonly [Value] | undefined)[] = [];
    const loops: Iterator<Value>[] = [];
    const start = (i: number) => {
      const name = vars[i]!.name;
      outer[i] = Object.hasOwn(cur, name) ? [cur[name]!] : undefined;
      loops.push(this.rangeValues(vars[i]!, cur, path));
    };
    start(0);
    while (loops.length > 0) {
      const i = loops.length - 1;
      const name = vars[i]!.name;
      const x = loops[i]!.next();
      if (x.done) {
        loops.pop();
        const before = outer[i];
        if (before === undefined) delete cur[name];
        else put(cur, name, before[0]);
        continue;
      }
      put(cur, name, x.value);
      if (i === vars.length - 1) yield { ...cur };
      else start(i + 1);
    }
  }

  private *rangeValues({ range }: RepeatVar, env: Env, path: Path): Generator<Value> {
    if (Array.isArray(range)) {
      // A variable is not a field (SPEC 3.5), so its values are walked under none, whatever its name.
      const values = range.map((x) => dataToValue(this.walk(x, env, path, undefined)));
      yield* values;
      return;
    }
    // SPEC 5.6: a range whose form is wrong, ends that do not parse included, is EVL-06. Both ends are
    // parsed before either is evaluated.
    const m = typeof range === "string" ? RANGE.exec(range) : null;
    const start = m === null ? undefined : rangeEnd(m[1]!, path);
    const end = m === null ? undefined : rangeEnd(m[2]!, path);
    if (start === undefined || end === undefined) {
      throw new EvalError("EVL-06", path, `range ${String(range)} is written "start..end" or as a list of values`);
    }
    const lo = ev(start, env, path);
    const hi = ev(end, env, path);
    if (!(lo instanceof Rational && hi instanceof Rational && lo.isInteger() && hi.isInteger())) {
      throw new EvalError("EVL-06", path, `both ends of range "${range}" must be integers`);
    }
    for (let n = lo.num; n <= hi.num; n++) yield Rational.of(n);
  }
}

// An end that does not parse is undefined. One that parses by SPEC but passes this implementation's
// limits keeps its EVL-01, as in any other expression.
function rangeEnd(src: string, path: Path): Ast | undefined {
  try {
    return parseExpr(src, path);
  } catch (e) {
    if (e instanceof EvalError && e.code === "EVL-01" && !e.message.includes(BEYOND_SPEC)) return undefined;
    throw e;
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
