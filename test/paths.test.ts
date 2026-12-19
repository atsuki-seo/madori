import { describe, expect, it } from "vitest";
import { resolvePath } from "../src/core/data/paths.ts";

describe("resolvePath", () => {
  it.each([
    ["a/b.yaml", "c.yaml", "a/c.yaml"],
    ["a/b.yaml", "../c.yaml", "c.yaml"],
    ["a/b.yaml", "./c.yaml", "a/c.yaml"],
    ["a/b.yaml", "x//y", "a/x/y"],
    ["a.yaml", "../../c.yaml", "../../c.yaml"],
    ["a/b.yaml", "../../c.yaml", "../c.yaml"],
    ["a/b.yaml", "/c.yaml", "/c.yaml"],
    ["a/b.yaml", "/../c.yaml", "/c.yaml"],
    ["/d.yaml", "../c.yaml", "/c.yaml"],
    ["a.yaml", "a/../../c.yaml", "../c.yaml"],
    ["d.yaml", "x/..", ""],
    ["a/b.yaml", "lib/", "a/lib"],
  ])("resolves %j + %j to %j", (fromFile, rel, expected) => {
    expect(resolvePath(fromFile, rel)).toBe(expected);
  });
});
