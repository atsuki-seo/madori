import { applyChanges } from "../../src/core/index.ts";
import type { Value } from "../lib/fixtures.ts";
import { fileReader, fromData } from "./evaluate.ts";
import { inputFields } from "./expr.ts";

export default (input: Value): unknown => {
  const { entry, files } = inputFields(input);
  if (typeof entry !== "string") throw new Error("entry is not a string");
  const r = applyChanges(entry, { readFile: fileReader(files) });
  if (r.ok) return { ok: fromData(r.doc) };
  return { error: { kind: "eval", code: r.error.code, path: [...r.error.path], message: r.error.message } };
};
