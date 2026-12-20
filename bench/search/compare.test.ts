import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compare, VARIANTS } from "./compare.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "madori-compare-test-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("compare", () => {
  for (const disk of [false, true]) {
    it(`every variant gives the base results, shapes ${disk ? "on disk" : "in memory"}`, async () => {
      const out = path.join(tmp, String(disk));
      const { rows, mismatches } = await compare({
        ns: [140_000],
        variants: [...VARIANTS],
        runs: 1,
        warmup: 1,
        threads: 3,
        synthThreads: 2,
        budgetMs: 60_000,
        disk,
        outDir: out,
        log: () => {},
      });
      expect(mismatches).toBe(0);
      expect(rows.every((r) => r.overruns === 0 && r.timesMs.length === 1)).toBe(true);
      expect(new Set(rows.map((r) => r.variant))).toEqual(new Set(VARIANTS));
      expect(rows.some((r) => (r.count ?? 0) > 0)).toBe(true);
      expect(fs.readFileSync(path.join(out, "summary.md"), "utf8")).toContain("| 140000 | S2-rooms-without-kitchen |");
      expect(rows.find((r) => r.query === "A9-or-heavy-deep-page")?.count).toBeGreaterThan(0);
    }, 120_000);
  }

  it("promotes each shape leaf once and measures shapes drawn from a pool", async () => {
    const out = path.join(tmp, "pool");
    const { rows, promotions, shapeBytes, mismatches } = await compare({
      ns: [140_000],
      variants: ["all", "compact", "compact+cache"],
      runs: 2,
      warmup: 1,
      threads: 3,
      synthThreads: 2,
      budgetMs: 60_000,
      disk: false,
      poolSize: 500,
      queries: ["S1-toilet-off-living", "S2-rooms-without-kitchen", "C1-broad-and-shape", "S4-clique-3"],
      outDir: out,
      log: () => {},
    });
    expect(mismatches).toBe(0);
    expect(rows.filter((r) => r.variant === "compact+cache").length).toBe(4);
    expect(promotions.map((p) => p.queries)).toEqual([["S1-toilet-off-living", "C1-broad-and-shape"], ["S2-rooms-without-kitchen"], ["S4-clique-3"]]);
    expect(promotions.every((p) => p.timesMs.length === 2 && p.factBytes === 2 * 4 * Math.ceil(140_000 / 32))).toBe(true);
    expect(new Set(shapeBytes.map((b) => b.form))).toEqual(new Set(["adjacency", "compact"]));
    const bytes = new Map(shapeBytes.map((b) => [b.form, b.bytes]));
    expect(bytes.get("compact")!).toBeLessThan(bytes.get("adjacency")! / 2);
    const md = fs.readFileSync(path.join(out, "summary.md"), "utf8");
    expect(md).toContain("rows draw from a pool of 500 shapes");
    expect(md).toContain("| promoted pattern |");
  }, 120_000);
});
