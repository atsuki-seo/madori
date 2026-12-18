import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyChanges, build, type Data, type Document, evaluate, type EvalResult, validate } from "../src/core/index.ts";

const EXAMPLES = "spec/examples";
const readFile = (path: string) => (existsSync(path) ? readFileSync(path) : undefined);

const examples = [
  ...readdirSync(EXAMPLES).filter((f) => f.endsWith(".yaml")),
  ...readdirSync(join(EXAMPLES, "build"))
    .filter((f) => f.endsWith(".resolved.yaml"))
    .map((f) => `build/${f}`),
].sort();

function load(file: string): Document {
  const path = join(EXAMPLES, file);
  const r: EvalResult = file.endsWith(".changes.yaml") ? applyChanges(path, { readFile }) : evaluate(path, { readFile });
  if (!r.ok) throw new Error(`${file}: ${r.error.code} ${r.error.message}`);
  return r.doc;
}

function deepFreeze<T extends Data>(d: T): T {
  if (d !== null && typeof d === "object") {
    for (const v of Object.values(d)) deepFreeze(v as Data);
    Object.freeze(d);
  }
  return d;
}

describe("validate and build leave their input unchanged", () => {
  it("cover every example", () => expect(examples.length).toBeGreaterThanOrEqual(9));

  it.each(examples)("%s", (file) => {
    const frozen = deepFreeze(load(file));
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(validate(frozen)).toEqual(validate(load(file)));
    const built = build(frozen);
    expect(built.ok).toBe(true);
    expect(built).toEqual(build(load(file)));
  });
});
