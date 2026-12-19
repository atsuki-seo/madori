import { type Data, type DataMap, dataNumber, dataToValue, isDataMap, type MutableDataMap, put } from "../data/index.ts";
import { BEYOND_SPEC, LIMITS } from "../expr/limits.ts";
import { type Env, EvalError, type Path, type Value } from "../expr/value.ts";
import type { Rotation } from "../geom/transform.ts";
import model from "../generated/model.json" with { type: "json" };
import { parseExpr } from "../expr/parser.ts";
import { Rational } from "../num/rational.ts";
import { expressionsIn } from "./expressions.ts";
import type { Library } from "./imports.ts";
import { type Source, type SourceMap, sourceKey } from "./load.ts";
import { inDependencyOrder, namesIn } from "./params.ts";
import type { Expansion, IncludeFrame, IncludeStack } from "./seam.ts";

interface Component {
  readonly def: Source;
  readonly ns: string | undefined;
}
export type ComponentTable = ReadonlyMap<string, Component>;

const ID = /^[a-z][a-z0-9_]*$/;
const PLANE_LISTS = ["edges", "spaces", "openings", "fixtures", "equipment"] as const;
const BODY_FIELDS = new Set(["params", "nodes", "include", ...PLANE_LISTS]);
// The body is walked in this order whatever order it is written in, as the reference does, so a body
// with several errors reports the same first one (S91).
const WALK_ORDER = ["nodes", ...PLANE_LISTS] as const;
const REFS = new Set(model.REF_FIELDS);
const MAP_KEY_FIELDS = new Set(["nodes", "heights"]);
const ROTATIONS = new Set([0n, 90n, 180n, 270n]);

export function buildComponentTable(components: Source | undefined, libraries: readonly Library[]): ComponentTable {
  const table = new Map<string, Component>();
  for (const lib of libraries) {
    for (const [key, def] of lib.components) {
      const name = sourceKey(key, ["imports", lib.alias]);
      table.set(`${lib.alias}.${name}`, { def, ns: lib.alias });
    }
  }
  if (components === undefined || components === null) return table;
  if (!(components instanceof Map)) throw new EvalError("EVL-12", ["components"], "components is a table of names to bodies");
  for (const [key, def] of components) {
    const name = sourceKey(key, ["components"]);
    if (!ID.test(name)) {
      throw new EvalError("EVL-12", ["components", name], `component name "${name}" is lower-case letters, digits, and _`);
    }
    table.set(name, { def, ns: undefined });
  }
  return table;
}

export function expandInclude(
  inc: Source,
  env: Env,
  path: Path,
  stack: IncludeStack,
  table: ComponentTable,
  x: Expansion,
): DataMap {
  if (!(inc instanceof Map)) throw new EvalError("EVL-12", path, "an include entry is a table");
  if (stack.length >= LIMITS.includeDepth) {
    throw new EvalError("EVL-12", path, `includes nest more than ${LIMITS.includeDepth} deep (${BEYOND_SPEC})`);
  }
  const field = (k: string, fallback: Source): Data => x.walk(inc.has(k) ? inc.get(k)! : fallback, env, [...path, k], k);

  const name = field("component", null);
  if (typeof name !== "string") throw new EvalError("EVL-03", path, "component names a component");
  const ns = stack.at(-1)?.ns;
  // SPEC 5.10: a bare name inside a library component means a component of the same library.
  const full = ns !== undefined && !name.includes(".") ? `${ns}.${name}` : name;
  const comp = table.get(full);
  if (comp === undefined) throw new EvalError("EVL-08", path, `component "${name}" does not exist`);
  if (stack.some((f) => f.name === full)) {
    throw new EvalError("EVL-08", path, `components include each other in a cycle: ${[...stack.map((f) => f.name), full].join(" -> ")}`);
  }
  const def = comp.def;
  if (!(def instanceof Map)) throw new EvalError("EVL-12", ["components", name], "a component body is a table");
  const as = field("as", null);
  if (typeof as !== "string" || !ID.test(as)) {
    throw new EvalError("EVL-03", [...path, "as"], `as "${String(as)}" is an id starting with a lower-case letter`);
  }

  const cenv = componentEnv(def, comp.ns === undefined, name, inc, env, path, x);
  for (const k of def.keys()) {
    if (typeof k !== "string" || !BODY_FIELDS.has(k)) {
      throw new EvalError("EVL-12", ["components", name, String(k)], `"${String(k)}" is not allowed in a component body`);
    }
  }
  const body = new Map<unknown, Source>();
  for (const k of [...WALK_ORDER, "include"]) if (def.has(k)) body.set(k, def.get(k)!);
  const frame: IncludeFrame = { name: full, ns: comp.ns ?? ns };
  const fragment = x.walkPlane(body, cenv, ["components", name], [...stack, frame]);

  const at = field("at", [0n, 0n]);
  const rotation = field("rotation_deg", 0n);
  const mirror = field("mirror", false);
  if (
    !(Array.isArray(at) && at.length === 2 && at.every((c) => typeof c === "bigint")) ||
    !(typeof rotation === "bigint" && ROTATIONS.has(rotation)) ||
    typeof mirror !== "boolean"
  ) {
    throw new EvalError("EVL-03", path, "at is two integer coordinates, rotation_deg is 0/90/180/270, and mirror is a boolean");
  }
  const offset: Point = [Rational.of(at[0] as bigint), Rational.of(at[1] as bigint)];
  return transformFragment(renameFragment(fragment, `${as}_`), offset, Number(rotation) as Rotation, mirror);
}

// SPEC 5.9 step 1: a document component sees the document parameters under its own; a library
// component sees only its own.
function componentEnv(def: SourceMap, seesDocument: boolean, name: string, inc: SourceMap, env: Env, path: Path, x: Expansion): Env {
  const declared = def.get("params") ?? new Map();
  if (!(declared instanceof Map)) throw new EvalError("EVL-12", ["components", name, "params"], "params is a table");
  // SPEC 6.2 step 4: params written as cases is the table its branch chooses, under the including scope.
  const [given, givenAt] = x.resolve(inc.get("params") ?? new Map(), env, [...path, "params"]);
  if (!(given instanceof Map)) throw new EvalError("EVL-12", givenAt, "params is a table");
  for (const k of given.keys()) {
    if (!declared.has(k)) {
      throw new EvalError("EVL-08", [...givenAt, String(k)], `component "${name}" has no parameter "${String(k)}"`);
    }
  }
  const decls = new Map<string, Source>();
  for (const [key, decl] of declared) decls.set(sourceKey(key, ["components", name, "params"]), decl);
  const defaultOf = (k: string): Source | undefined => {
    const decl = decls.get(k);
    return !given.has(k) && decl instanceof Map && decl.has("default") ? decl.get("default") : undefined;
  };
  // SPEC 5.5 as for the document's parameters: a default reads the other parameters of its component
  // whatever order they are declared in. An expression that does not parse adds no name here; the walk
  // reports it where it is written.
  const deps = new Map<string, string[]>();
  for (const k of decls.keys()) {
    const names = new Set<string>();
    const d = defaultOf(k);
    for (const src of d === undefined ? [] : expressionsIn(d, undefined)) {
      try {
        namesIn(parseExpr(src, []), names);
      } catch {
        continue;
      }
    }
    deps.set(k, [...names].filter((n) => decls.has(n)).sort());
  }
  const cenv: { [key: string]: Value } = seesDocument ? { ...x.params } : {};
  inDependencyOrder([...decls.keys()], deps, ["components", name, "params"], (k) => {
    let value: Data;
    const d = defaultOf(k);
    // A parameter is not a field (SPEC 3.5), so its value is walked under none, whatever its name.
    if (given.has(k)) value = x.walk(given.get(k)!, env, [...givenAt, k], undefined);
    else if (d !== undefined) value = x.walk(d, cenv, ["components", name, "params", k], undefined);
    else throw new EvalError("EVL-08", givenAt, `component "${name}" needs parameter "${k}"`);
    put(cenv, k, dataToValue(value));
  });
  return cenv;
}

export function renameFragment(fragment: DataMap, prefix: string): DataMap {
  const local = new Set<string>(isDataMap(fragment.nodes) ? Object.keys(fragment.nodes) : []);
  for (const k of PLANE_LISTS) {
    const list = fragment[k];
    if (!Array.isArray(list)) continue;
    for (const el of list as readonly Data[]) {
      if (!isDataMap(el)) continue;
      if (typeof el.id === "string") local.add(el.id);
      if (typeof el.group === "string") local.add(el.group);
      const circuits = isDataMap(el.spec) ? el.spec.circuits : undefined;
      if (!Array.isArray(circuits)) continue;
      for (const c of circuits as readonly Data[]) if (isDataMap(c) && typeof c.id === "string") local.add(c.id);
    }
  }
  const fix = (d: Data, key: string | undefined): Data => {
    if (Array.isArray(d)) return d.map((v: Data) => fix(v, key));
    if (isDataMap(d)) {
      const out: MutableDataMap = {};
      for (const [k, v] of Object.entries(d)) {
        const nk = key !== undefined && MAP_KEY_FIELDS.has(key) && local.has(k) ? prefix + k : k;
        const ownId = (k === "id" || k === "group") && typeof v === "string" && local.has(v);
        put(out, nk, ownId ? prefix + v : fix(v, k));
      }
      return out;
    }
    if (typeof d === "string" && key !== undefined && REFS.has(key) && local.has(d)) return prefix + d;
    return d;
  };
  return fix(fragment, undefined) as DataMap;
}

type Point = readonly [Rational, Rational];

function num(d: Data | undefined): Rational | undefined {
  if (typeof d === "bigint") return Rational.of(d);
  return d instanceof Rational ? d : undefined;
}

function assoc(m: DataMap, key: string, value: Data): DataMap {
  const out: MutableDataMap = { ...m };
  put(out, key, value);
  return out;
}

// SPEC 5.9 step 4 and 4.6: mirror, then rotate counter-clockwise, then add `at`. The same steps as
// geom/transform.ts, but on exact numbers, since resolved documents keep them exact (SPEC 3.6).
export function transformFragment(fragment: DataMap, at: Point, rotation: Rotation, mirror: boolean): DataMap {
  const point = (p: Data): Data => {
    const x0 = Array.isArray(p) && p.length === 2 ? num(p[0]) : undefined;
    const y0 = Array.isArray(p) && p.length === 2 ? num(p[1]) : undefined;
    if (x0 === undefined || y0 === undefined) return p;
    let [x, y] = [mirror ? x0.neg() : x0, y0];
    for (let i = 0; i < rotation / 90; i++) [x, y] = [y.neg(), x];
    return [dataNumber(x.add(at[0])), dataNumber(y.add(at[1]))];
  };
  const angle = (d: Data): Data => {
    const a = num(d);
    if (a === undefined) return d;
    const r = mirror ? Rational.of(180n).sub(a) : a;
    return dataNumber(r.add(Rational.of(BigInt(rotation))).mod(Rational.of(360n)));
  };
  const out: MutableDataMap = { ...fragment };
  const each = (key: string, f: (el: DataMap) => DataMap) => {
    const list = out[key];
    if (Array.isArray(list)) put(out, key, (list as readonly Data[]).map((el) => (isDataMap(el) ? f(el) : el)));
  };
  const nodes: MutableDataMap = {};
  if (isDataMap(fragment.nodes)) for (const [k, p] of Object.entries(fragment.nodes)) put(nodes, k, point(p));
  put(out, "nodes", nodes);
  each("edges", (e) => {
    const sagitta = isDataMap(e.arc) ? num(e.arc.sagitta_mm) : undefined;
    if (!mirror || sagitta === undefined) return e;
    return assoc(e, "arc", assoc(e.arc as DataMap, "sagitta_mm", dataNumber(sagitta.neg())));
  });
  each("fixtures", (f) => {
    let r = f;
    if (Object.hasOwn(f, "center")) r = assoc(r, "center", point(f.center!));
    if (Object.hasOwn(f, "front_deg")) r = assoc(r, "front_deg", angle(f.front_deg!));
    return r;
  });
  each("equipment", (q) => {
    if (!isDataMap(q.mount) || !Object.hasOwn(q.mount, "at")) return q;
    return assoc(q, "mount", assoc(q.mount, "at", point(q.mount.at!)));
  });
  each("spaces", (s) => {
    const run = isDataMap(s.spec) ? s.spec.run : undefined;
    if (!isDataMap(run)) return s;
    let moved = run;
    for (const k of ["from", "to"]) if (Object.hasOwn(run, k)) moved = assoc(moved, k, point(run[k]!));
    return assoc(s, "spec", assoc(s.spec as DataMap, "run", moved));
  });
  return out;
}
