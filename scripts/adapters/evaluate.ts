import { type Data, evaluate } from "../../src/core/index.ts";
import { Rational } from "../../src/core/num/rational.ts";
import { Num, type Value } from "../lib/fixtures.ts";
import { inputFields } from "./expr.ts";

export function fromData(d: Data): Value {
  if (typeof d === "bigint") return new Num(d, 1n);
  if (d instanceof Rational) return new Num(d.num, d.den);
  if (Array.isArray(d)) return d.map(fromData);
  if (d !== null && typeof d === "object") {
    return Object.fromEntries(Object.entries(d).map(([k, x]) => [k, fromData(x)]));
  }
  return d as Value;
}

export function fileReader(files: Value | undefined): (path: string) => Uint8Array | undefined {
  if (files === null || typeof files !== "object" || Array.isArray(files)) throw new Error("files is not an object");
  const table = files as Record<string, Value>;
  const encoder = new TextEncoder();
  return (path) => {
    if (!Object.hasOwn(table, path)) return undefined;
    const text = table[path];
    if (typeof text !== "string") throw new Error(`file ${path} is not text`);
    return encoder.encode(text);
  };
}

export default (input: Value): unknown => {
  const { entry, files, params } = inputFields(input);
  if (typeof entry !== "string") throw new Error("entry is not a string");
  const overrides = Object.fromEntries(
    Object.entries(inputFields(params ?? {})).map(([k, v]) => {
      if (typeof v !== "string") throw new Error(`--param ${k} is not a string`);
      return [k, v];
    }),
  );
  const r = evaluate(entry, { readFile: fileReader(files), params: overrides });
  if (r.ok) return { ok: fromData(r.doc) };
  return { error: { kind: "eval", code: r.error.code, path: [...r.error.path], message: r.error.message } };
};
