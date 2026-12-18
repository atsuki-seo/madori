import { describe, expect, it } from "vitest";
import { build, validate } from "../src/core/index.ts";

describe("public API", () => {
  it("throws until implemented", () => {
    expect(() => validate({})).toThrow("not implemented");
    expect(() => build({})).toThrow("not implemented");
  });
});
