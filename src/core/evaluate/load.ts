import { Composer, type CST, isAlias, isNode, LineCounter, Parser, visit } from "yaml";
import { BEYOND_SPEC, LIMITS } from "../expr/limits.ts";
import { EvalError, type Path, type Value } from "../expr/value.ts";
import { rationalFromYaml } from "../num/decimal.ts";
import type { Rational } from "../num/rational.ts";
import { type Data, dataNumber, type MutableDataMap, put } from "./data.ts";

// Returns undefined when the file does not exist. Paths are POSIX; the core resolves relative paths
// before calling this.
export type ReadFile = (path: string) => Uint8Array | undefined;

// `readFile` is the caller's code, so it may throw or return something other than bytes.
export function readSource(readFile: ReadFile, file: string, code: string, path: Path, what: string): Uint8Array {
  let bytes: unknown;
  try {
    bytes = readFile(file);
  } catch (err) {
    throw new EvalError(code, path, `cannot read ${what} ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (bytes === undefined) throw new EvalError(code, path, `${what} ${file} does not exist`);
  // Bytes made in another realm (a browser frame, a vm context) fail `instanceof Uint8Array`.
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") {
    throw new EvalError(code, path, `reading ${what} ${file} gave no bytes`);
  }
  return bytes as Uint8Array;
}

// A document as read, before evaluation. Maps keep YAML's own key types, so a key that is not a
// string (EVL-12) is still visible when the evaluator reaches it.
export type Source = null | boolean | string | bigint | number | Source[] | SourceMap;
export type SourceMap = Map<unknown, Source>;

const YAML_OPTIONS = {
  version: "1.2",
  schema: "core",
  intAsBigInt: true,
  logLevel: "error",
} as const;

const UTF8 = new TextDecoder("utf-8", { fatal: true });

// `yaml` composes documents recursively, so nesting deep enough overflows the call stack; its CST
// parser keeps an explicit stack, so the depth is measured on the CST, which is then composed.
function yamlDepth(tokens: readonly CST.Token[]): number {
  let deepest = 0;
  const pending: [CST.Token, number][] = [];
  for (const token of tokens) if (token.type === "document" && token.value) pending.push([token.value, 1]);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [token, depth] = next;
    if (!("items" in token)) continue;
    if (depth > deepest) deepest = depth;
    for (const item of token.items) {
      if ("key" in item && item.key) pending.push([item.key, depth + 1]);
      if ("value" in item && item.value) pending.push([item.value, depth + 1]);
    }
  }
  return deepest;
}

// SPEC 3.1 allows no anchors, aliases, or tags. `yaml` would expand aliases and turn tags such as
// !!set and !!binary into values outside `Source`, or an unknown tag silently into a string.
export function parseSourceText(text: string, path: Path): Source {
  const lines = new LineCounter();
  const tokens = [...new Parser(lines.addNewLine).parse(text)];
  if (yamlDepth(tokens) > LIMITS.yamlDepth) {
    throw new EvalError("EVL-12", path, `the YAML nests more than ${LIMITS.yamlDepth} deep (${BEYOND_SPEC})`);
  }
  const docs = [...new Composer(YAML_OPTIONS).compose(tokens, true, text.length)];
  if (docs.length > 1) throw new EvalError("EVL-12", path, "the file holds more than one YAML document");
  const doc = docs[0]!;
  const [err] = doc.errors;
  if (err !== undefined) {
    const at = lines.linePos(err.pos[0]);
    throw new EvalError("EVL-12", path, `not a YAML 1.2 document: ${err.message} at line ${at.line}, column ${at.col}`);
  }
  let found: string | undefined;
  visit(doc, (_key, node) => {
    if (isAlias(node)) found = `alias *${node.source}`;
    else if (isNode(node) && node.anchor !== undefined) found = `anchor &${node.anchor}`;
    else if (isNode(node) && node.tag !== undefined) found = `tag ${node.tag}`;
    return found === undefined ? undefined : visit.BREAK;
  });
  if (found !== undefined) throw new EvalError("EVL-12", path, `documents use no anchors, aliases, or tags (found ${found})`);
  return doc.toJS({ mapAsMap: true }) as Source;
}

export function parseSource(bytes: Uint8Array, path: Path): Source {
  let text: string;
  try {
    text = UTF8.decode(bytes);
  } catch {
    throw new EvalError("EVL-12", path, "the file is not UTF-8");
  }
  return parseSourceText(text, path);
}

function sourceRational(x: bigint | number, path: Path): Rational {
  if (typeof x === "number" && !Number.isFinite(x)) {
    throw new EvalError("EVL-12", path, `${x} is not a number JSON can hold`);
  }
  return rationalFromYaml(x);
}

export function sourceNumber(x: bigint | number, path: Path): bigint | Rational {
  return dataNumber(sourceRational(x, path));
}

export function sourceKey(k: unknown, path: Path): string {
  if (typeof k !== "string") throw new EvalError("EVL-12", path, `key ${String(k)} is not a string`);
  return k;
}

export function sourceToData(s: Source, path: Path): Data {
  if (s instanceof Map) {
    const out: MutableDataMap = {};
    for (const [k, v] of s) {
      const key = sourceKey(k, path);
      put(out, key, sourceToData(v, [...path, key]));
    }
    return out;
  }
  if (Array.isArray(s)) return s.map((x, i) => sourceToData(x, [...path, i]));
  if (typeof s === "bigint" || typeof s === "number") return sourceNumber(s, path);
  return s;
}

export function sourceToValue(s: Source, path: Path): Value {
  if (s instanceof Map) {
    const out: { [key: string]: Value } = {};
    for (const [k, v] of s) {
      const key = sourceKey(k, path);
      put(out, key, sourceToValue(v, [...path, key]));
    }
    return out;
  }
  if (Array.isArray(s)) return s.map((x, i) => sourceToValue(x, [...path, i]));
  if (typeof s === "bigint" || typeof s === "number") return sourceRational(s, path);
  return s;
}
