import { describe, expect, it } from "vitest";
import { build, validate } from "../src/core/index.ts";

describe("public API", () => {
  it("validates an empty document as a schema violation", () => {
    expect(validate({}).items.map((i) => i.code)).toContain("SCH-01");
  });

  it("throws until implemented", () => {
    expect(() => build({})).toThrow("not implemented");
  });
});
