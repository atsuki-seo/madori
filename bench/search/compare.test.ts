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
});
