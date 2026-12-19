import { dataDepth, type DataMap, type MutableDataMap, put, valueToData } from "../data/index.ts";
import { toJson } from "../expr/eval.ts";
import { BEYOND_SPEC, LIMITS } from "../expr/limits.ts";
import { type Env, EvalError, kindOf } from "../expr/value.ts";
import pkg from "../../../package.json" with { type: "json" };
import { buildComponentTable } from "./components.ts";
import { loadImports, sha256Hex } from "./imports.ts";
import { parseSource, parseSourceText, type ReadFile, readSource, type Source } from "./load.ts";
import { evalParams } from "./params.ts";
import { applyRules } from "./rules.ts";
import { Expander } from "./walk.ts";

export const EVALUATOR = { name: "madori-ts-evaluator", version: pkg.version } as const;

const TOP_LEVEL = new Set(["madori", "listing", "site", "buildings", "params", "components", "imports", "rules", "provenance"]);
const NOT_EXPANDED = new Set(["params", "components", "imports", "rules", "provenance"]);

export interface EvaluateOptions {
  readonly readFile: ReadFile;
  // Raw `--param name=value` values; each is read as YAML (S98).
  readonly params?: Readonly<Record<string, string>>;
}

export function evaluateFile(entryPath: string, opts: EvaluateOptions): DataMap {
  const raw = readSource(opts.readFile, entryPath, "EVL-09", [], "the entry");
  const doc = parseSource(raw, []);
  if (!(doc instanceof Map)) throw new EvalError("EVL-12", [], "the document is not a table");
  for (const k of doc.keys()) {
    if (typeof k !== "string" || !TOP_LEVEL.has(k)) {
      throw new EvalError("EVL-12", [String(k)], `"${String(k)}" is not allowed at the top of the document`);
    }
  }
  // SPEC 11: a reader rejects an unknown major version. A minor version (1.x) only adds compatible
  // items, and a missing or non-string version is left to validation (SCH-01).
  const version = doc.get("madori");
  if (typeof version === "string" && version.split(".")[0] !== "1") {
    throw new EvalError("EVL-12", ["madori"], `madori "${version}" is a major version this evaluator does not know`);
  }

  const overrides = new Map<string, Source>();
  for (const [k, v] of Object.entries(opts.params ?? {})) {
    if (typeof v !== "string") throw new EvalError("EVL-03", ["params", k], `the value given for parameter "${k}" is not a string`);
    overrides.set(k, parseSourceText(v, ["params", k]));
  }
  const params = evalParams(doc.get("params"), overrides);
  const libraries = loadImports(doc.get("imports"), entryPath, opts.readFile);
  const expander = new Expander(params, buildComponentTable(doc.get("components"), libraries));

  const body = new Map([...doc].filter(([k]) => !NOT_EXPANDED.has(k as string)));
  const expanded = expander.walk(body, params, [], undefined) as DataMap;
  const { doc: out, applied } = applyRules(expanded, doc.get("rules"), expander);

  const provenance: MutableDataMap = {
    evaluator: { ...EVALUATOR },
    source_sha256: sha256Hex(raw),
    params: paramsRecord(params),
  };
  if (libraries.length > 0) provenance.imports = Object.fromEntries(libraries.map((l) => [l.alias, l.sha256]));
  if (applied !== undefined) {
    const record: MutableDataMap = {};
    for (const [id, units] of applied) put(record, id, [...units]);
    provenance.rules_applied = record;
  }
  const result: MutableDataMap = { ...out };
  put(result, "provenance", provenance);
  // A document may read within the YAML limit and still resolve deeper, as when a deep parameter is
  // recorded under provenance; written out, it could not be read back.
  if (dataDepth(result) > LIMITS.yamlDepth) {
    throw new EvalError("EVL-12", [], `the resolved document nests more than ${LIMITS.yamlDepth} deep (${BEYOND_SPEC})`);
  }
  return result;
}

function paramsRecord(params: Env): DataMap {
  const out: MutableDataMap = {};
  for (const [k, v] of Object.entries(params)) {
    const kind = kindOf(v);
    put(out, k, kind === "list" || kind === "map" ? valueToData(v) : toJson(v, ["params", k]));
  }
  return out;
}
