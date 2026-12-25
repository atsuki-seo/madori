import { describe, expect, it } from "vitest";
import { combineHitHashes, HitHasher, Rng } from "./model.ts";

describe("combineHitHashes", () => {
  it("gives the digest of the union of disjoint parts", () => {
    const rng = new Rng(3);
    const whole = new HitHasher();
    const parts = [new HitHasher(), new HitHasher(), new HitHasher()];
    for (let id = 0; id < 50_000; id++) {
      if (rng.float() < 0.4) continue;
      whole.add(id);
      parts[id % 3]!.add(id);
    }
    expect(combineHitHashes(parts.map((p) => p.digest()))).toBe(whole.digest());
  });

  it("is the empty digest for no parts", () => {
    expect(combineHitHashes([])).toBe(new HitHasher().digest());
  });
});
