import { readFileSync } from "node:fs";
import vm from "node:vm";
import { build as bundle } from "esbuild";
import { describe, expect, it } from "vitest";
import { compareExpect, type Fixture, parseFixture, parseFixtureJson, toExpect, type ValueObject } from "../scripts/lib/fixtures.ts";

function fixture(id: string): Fixture {
  return parseFixture(id, readFileSync(`conformance/fixtures/${id}`, "utf8"));
}

// Runs inside the sandbox. Results leave it as fixture JSON, so no object crosses between realms.
const IN_SANDBOX = `(() => {
  const enc = (v) =>
    typeof v === "bigint" ? { $int: String(v) }
    : v instanceof Object && typeof v.num === "bigint" && typeof v.den === "bigint" ? { $frac: v.num + "/" + v.den }
    : Array.isArray(v) ? v.map(enc)
    : v instanceof Object ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]))
    : v;
  const files = JSON.parse(filesJson);
  const readFile = (p) => (Object.hasOwn(files, p) ? new TextEncoder().encode(files[p]) : undefined);
  const r = madori.evaluate(entry, { readFile });
  if (!r.ok) throw new Error(r.error.code + " " + r.error.message);
  const items = madori.validate(r.doc).items.map((i) => [i.severity, i.code, i.message]);
  const b = madori.build(r.doc, { source: entry });
  return JSON.stringify({
    evaluate: { ok: enc(r.doc) },
    validate: { ok: { items } },
    build: b.ok ? { ok: enc(b.result) } : { error: { kind: "rejected" } },
  });
})()`;

describe("the core runs without Node (S70)", () => {
  it("bundles for the browser and evaluates, validates, and builds minimal_1k.yaml in a bare context", async () => {
    const out = await bundle({
      entryPoints: ["src/core/index.ts"],
      bundle: true,
      platform: "browser",
      format: "iife",
      globalName: "madori",
      write: false,
      logLevel: "silent",
    });
    const evaluated = fixture("evaluate/example-minimal_1k.json");
    const { entry, files } = evaluated.input as ValueObject;

    // A fresh context has only the ECMAScript globals; TextEncoder and TextDecoder are the Web APIs the
    // core needs, present in every browser.
    const context = vm.createContext({ TextEncoder, TextDecoder, entry, filesJson: JSON.stringify(files) });
    expect(vm.runInContext("[typeof process, typeof require, typeof Buffer, typeof global]", context)).toEqual(
      Array(4).fill("undefined"),
    );
    vm.runInContext(out.outputFiles[0]!.text, context);
    const results = parseFixtureJson(vm.runInContext(IN_SANDBOX, context) as string) as ValueObject;

    for (const [kind, id] of [
      ["evaluate", "evaluate/example-minimal_1k.json"],
      ["validate", "validate/example-minimal_1k.json"],
      ["build", "build/example-minimal_1k.json"],
    ] as const) {
      expect(compareExpect(fixture(id), toExpect(results[kind], kind)), kind).toMatchObject({ match: true });
    }
  });
});
