import { describe, expect, it } from "vitest";
import type { Measurement } from "./report.ts";
import { runUpdateScenario } from "./updates.ts";

const PER_FLOOR = 6;
const TOPS = [2, 3];
const OPTS = { runs: 1 };

const finite = (ms: readonly Measurement[]) => {
  for (const m of ms) {
    expect(m.timesMs.length, m.step).toBeGreaterThan(0);
    for (const t of m.timesMs) expect(Number.isFinite(t) && t >= 0, `${m.step} ${t}`).toBe(true);
    expect(Number.isFinite(m.p50Ms), m.step).toBe(true);
  }
};

describe("update scenarios", () => {
  it("ingest-docs times every document and extrapolates", async () => {
    const ms = await runUpdateScenario({ kind: "ingest-docs", id: "t", tier: "smoke", spaces: [6, 12], docs: 3 }, OPTS);
    expect(ms.map((m) => m.timesMs.length)).toEqual([3, 3]);
    expect(ms[0]!.step).toContain("6-spaces");
    expect(ms[0]!.notes[0]).toContain("65,000,000 units");
    finite(ms);
  });

  it("ingest-building times three steps per size and notes the growth", async () => {
    const ms = await runUpdateScenario({ kind: "ingest-building", id: "t", tier: "smoke", perFloor: PER_FLOOR, tops: TOPS }, OPTS);
    expect(ms.map((m) => `${m.step}:${m.n}`)).toEqual([
      "evaluate:6",
      "validate:6",
      "build:6",
      "evaluate:12",
      "validate:12",
      "build:12",
    ]);
    finite(ms);
    for (const m of ms.slice(3)) expect(m.notes.some((x) => x.startsWith("growth vs n=6"))).toBe(true);
    for (const m of ms.slice(3)) expect(m.notes.some((x) => x.includes("self time") && x.includes("%"))).toBe(true);
  });

  it("ruleset-bump gives the same codes on both paths and changes some", async () => {
    const ms = await runUpdateScenario({ kind: "ruleset-bump", id: "t", tier: "smoke", perFloor: PER_FLOOR, tops: TOPS }, OPTS);
    expect(ms.map((m) => m.step)).toEqual(["full-build", "layout-only", "full-build", "layout-only"]);
    finite(ms);
    for (const m of ms) {
      expect(m.mismatches).toBe(0);
      expect(m.count).toBeGreaterThanOrEqual(1);
    }
    expect(ms[1]!.p50Ms).toBeLessThan(ms[0]!.p50Ms);
  });

  it("change-ripple applies a conforming change that reaches other units", async () => {
    const ms = await runUpdateScenario({ kind: "change-ripple", id: "t", tier: "smoke", perFloor: PER_FLOOR, tops: TOPS }, OPTS);
    expect(ms.map((m) => m.step)).toEqual(["apply-changes", "rebuild", "apply-changes", "rebuild"]);
    finite(ms);
    for (const m of ms) expect(m.count).toBeGreaterThanOrEqual(1);
    expect(ms[0]!.count).toBe(PER_FLOOR);
  });
});
