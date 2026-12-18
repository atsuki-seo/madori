import { parse } from "yaml";
import { EvalError, type Path, type Value } from "../expr/value.ts";
import { rationalFromYaml } from "../num/decimal.ts";
import type { Rational } from "../num/rational.ts";
import { type Data, dataNumber, type MutableDataMap, put } from "./data.ts";

// Returns undefined when the file does not exist. Paths are POSIX; the core resolves relative paths
// before calling this.
export type ReadFile = (path: string) => Uint8Array | undefined;

// A document as read, before evaluation. Maps keep YAML's own key types, so a key that is not a
// string (EVL-12) is still visible when the evaluator reaches it.
export type Source = null | boolean | string | bigint | number | Source[] | SourceMap;
export type SourceMap = Map<unknown, Source>;

const YAML_OPTIONS = {
  version: "1.2",
  schema: "core",
  intAsBigInt: true,
  mapAsMap: true,
  logLevel: "error",
} as const;

const UTF8 = new TextDecoder("utf-8", { fatal: true });

export function parseSourceText(text: string, path: Path): Source {
  try {
    return parse(text, YAML_OPTIONS) as Source;
  } catch (err) {
    throw new EvalError("EVL-12", path, `not a YAML 1.2 document: ${(err as Error).message}`);
  }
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
