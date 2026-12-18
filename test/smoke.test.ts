import { describe, expect, it } from "vitest";
import { applyChanges, build, validate } from "../src/core/index.ts";

describe("public API", () => {
  const readFile = (): Uint8Array => new Uint8Array();

  it("throws until implemented", () => {
    expect(() => applyChanges("c.yaml", { readFile })).toThrow("not implemented");
    expect(() => validate({})).toThrow("not implemented");
    expect(() => build({})).toThrow("not implemented");
  });
});
