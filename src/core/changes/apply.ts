import { type Data, type DataMap, isDataMap, put } from "../data/index.ts";
import { BEYOND_SPEC, LIMITS } from "../expr/limits.ts";
import { EvalError, type Path } from "../expr/value.ts";
import { EVALUATOR } from "../evaluate/evaluator.ts";
import type { Rational } from "../num/rational.ts";
import type { Issue } from "../validate/issue.ts";

export type Validate = (doc: DataMap) => readonly Issue[];

type Node = null | boolean | string | bigint | Rational | Node[] | NodeMap;
type NodeMap = { [key: string]: Node };

type Change =
  | { op: "set"; target: string; path: string[]; value: Data }
  | { op: "add"; parent: string; collection: string; value: Data }
  | { op: "remove"; target: string }
  | { op: "replace"; target: string; value: Data };

interface Location {
  holder: Node[] | NodeMap;
  key: number | string;
  element: NodeMap;
}

// `base` is never modified, so a failure applies nothing (SPEC 7).
export function applyChangeList(base: DataMap, changes: readonly Data[], changesSha256: string, validate: Validate): DataMap {
  const doc = thaw(base) as NodeMap;
  changes.forEach((raw, i) => applyChange(doc, parseChange(raw, ["changes", i]), ["changes", i]));

  const errors = validate(doc).filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    const shown = errors.slice(0, 3).map((e) => `${e.code} ${e.message}`);
    throw new EvalError("CHG-04", [], `the document with the changes applied does not validate: ${shown.join("; ")}`);
  }

  let provenance = doc.provenance;
  if (!isNodeMap(provenance)) {
    provenance = { evaluator: { ...EVALUATOR } };
    put(doc, "provenance", provenance);
  }
  const recorded = Array.isArray(provenance.changes) ? provenance.changes : [];
  put(provenance, "changes", [...recorded, changesSha256]);
  return doc;
}

function applyChange(doc: NodeMap, change: Change, path: Path): void {
  switch (change.op) {
    case "set":
      setPath(findTarget(doc, change.target, path).element, change.path, thaw(change.value), path);
      return;
    case "add": {
      const parent = findTarget(doc, change.parent, path).element;
      if (!Object.hasOwn(parent, change.collection)) put(parent, change.collection, []);
      const collection = parent[change.collection];
      if (!Array.isArray(collection)) {
        throw new EvalError("CHG-01", path, `"${change.collection}" of "${change.parent}" is not an array`);
      }
      collection.push(thaw(change.value));
      return;
    }
    case "remove": {
      const { holder, key } = findTarget(doc, change.target, path);
      if (Array.isArray(holder)) holder.splice(key as number, 1);
      else delete holder[key];
      return;
    }
    case "replace": {
      const { holder, key, element } = findTarget(doc, change.target, path);
      if (!isDataMap(change.value) || change.value.id !== element.id) {
        throw new EvalError("CHG-03", path, `replace cannot change the id of "${change.target}"`);
      }
      const value = thaw(change.value);
      if (Array.isArray(holder)) holder[key as number] = value;
      else put(holder, key as string, value);
      return;
    }
  }
}

function parseChange(raw: Data, path: Path): Change {
  if (!isDataMap(raw)) throw new EvalError("CHG-01", path, "a change is not a table");
  const field = (name: string): string => {
    const v = raw[name];
    if (typeof v !== "string") throw new EvalError("CHG-01", path, `the change needs "${name}" as a string`);
    return v;
  };
  const value = (): Data => {
    if (!Object.hasOwn(raw, "value")) throw new EvalError("CHG-01", path, 'the change needs "value"');
    return raw.value as Data;
  };
  switch (raw.op) {
    case "set": {
      const p = raw.path;
      if (typeof p !== "string" && typeof p !== "bigint") {
        throw new EvalError("CHG-01", path, 'the change needs "path" as a string');
      }
      const keys = String(p).split(".");
      if (keys.length > LIMITS.changePathKeys) {
        throw new EvalError("CHG-01", path, `"path" has more than ${LIMITS.changePathKeys} keys (${BEYOND_SPEC})`);
      }
      return { op: "set", target: field("target"), path: keys, value: value() };
    }
    case "add":
      return { op: "add", parent: field("parent"), collection: field("collection"), value: value() };
    case "remove":
      return { op: "remove", target: field("target") };
    case "replace":
      return { op: "replace", target: field("target"), value: value() };
    default:
      throw new EvalError("CHG-01", path, `there is no op "${String(raw.op)}" (set / add / remove / replace)`);
  }
}

const INDEX = /^[0-9]+$/;

function setPath(element: NodeMap, keys: readonly string[], value: Node, path: Path): void {
  const fail = (why: string) => new EvalError("CHG-01", path, `path "${keys.join(".")}": ${why}`);
  let cur: Node = element;
  for (const [i, key] of keys.entries()) {
    const last = i === keys.length - 1;
    if (Array.isArray(cur)) {
      const n = INDEX.test(key) ? Number(key) : -1;
      if (n < 0 || n >= cur.length) throw fail(`"${key}" is not an index of the array`);
      if (last) cur[n] = value;
      else cur = cur[n] as Node;
    } else if (isNodeMap(cur)) {
      if (last) put(cur, key, value);
      else {
        if (!Object.hasOwn(cur, key)) put(cur, key, {});
        cur = cur[key] as Node;
      }
    } else {
      throw fail(`"${key}" is inside a value that is neither a table nor an array`);
    }
  }
}

// An address is `id` for an element of the document scope, or `scope/id` for an element inside a unit
// type or a building floor (SPEC 7, 3.2). Unit types and building floors are themselves document-scope
// elements; everything else inside them belongs to their scope, and `scope/id` never names the scope
// element itself. The value of an `ext` key (SPEC 11) and the top-level `provenance` (4.10, which holds
// parameter values verbatim) are outside the model, so no element is looked for in them.
function findTarget(doc: NodeMap, address: string, path: Path): Location {
  const slash = address.indexOf("/");
  const scope = slash < 0 ? undefined : address.slice(0, slash);
  const id = slash < 0 ? address : address.slice(slash + 1);
  const hits: Location[] = [];

  const scan = (node: Node, inScope: boolean, holder: Location["holder"], key: number | string): void => {
    if (Array.isArray(node)) {
      node.forEach((x, i) => scan(x, inScope, node, i));
      return;
    }
    if (!isNodeMap(node)) return;
    if (inScope && node.id === id) hits.push({ holder, key, element: node });
    scanFields(node, inScope);
  };
  const scanFields = (node: NodeMap, inScope: boolean): void => {
    for (const [k, v] of Object.entries(node)) {
      if (k === "ext" || (node === doc && k === "provenance")) continue;
      if ((k === "unit_types" || k === "floors") && Array.isArray(v)) {
        v.forEach((t, i) => {
          if (!isNodeMap(t)) return scan(t, false, v, i);
          if (scope === undefined && t.id === id) hits.push({ holder: v, key: i, element: t });
          scanFields(t, scope !== undefined && t.id === scope);
        });
      } else {
        scan(v, inScope, node, k);
      }
    }
  };
  scanFields(doc, scope === undefined);

  if (hits.length === 1) return hits[0]!;
  throw new EvalError("CHG-01", path, `the target "${address}" ${hits.length === 0 ? "does not exist" : "is not unique"}`);
}

function isNodeMap(n: Node | undefined): n is NodeMap {
  return isDataMap(n as Data | undefined);
}

function thaw(d: Data): Node {
  if (Array.isArray(d)) return d.map(thaw);
  if (isDataMap(d)) {
    const out: NodeMap = {};
    for (const [k, v] of Object.entries(d)) put(out, k, thaw(v));
    return out;
  }
  return d as Node;
}
