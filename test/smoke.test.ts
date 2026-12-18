import { describe, expect, it } from "vitest";
import { build, validate } from "../src/core/index.ts";

describe("public API", () => {
  it("validates an empty document as a schema violation", () => {
    expect(validate({}).items.map((i) => i.code)).toContain("SCH-01");
  });

  it("rejects building an empty document", () => {
    const r = build({});
    expect(r.ok).toBe(false);
    expect(r.ok ? [] : r.items.map((i) => i.code)).toContain("SCH-01");
  });
});
