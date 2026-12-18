import { readFileSync } from "node:fs";
import vm from "node:vm";
import { build as bundle } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { compareExpect, type Fixture, parseFixture, parseFixtureJson, toExpect, type ValueObject } from "../scripts/lib/fixtures.ts";

function fixture(id: string): Fixture {
  return parseFixture(id, readFileSync(`conformance/fixtures/${id}`, "utf8"));
}

// Runs inside the sandbox. Results leave it as fixture JSON, so no object crosses between realms.
const RUN_JOB = `globalThis.runJob = (jobJson) => {
  const enc = (v) =>
    typeof v === "bigint" ? { $int: String(v) }
    : v instanceof Object && typeof v.num === "bigint" && typeof v.den === "bigint" ? { $frac: v.num + "/" + v.den }
    : Array.isArray(v) ? v.map(enc)
    : v instanceof Object ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)]))
    : v;
  const job = JSON.parse(jobJson);
  const readFile = (p) => (Object.hasOwn(job.files, p) ? new TextEncoder().encode(job.files[p]) : undefined);
  const r = job.op === "changes" ? madori.applyChanges(job.entry, { readFile }) : madori.evaluate(job.entry, { readFile });
  if (!r.ok) return JSON.stringify({ error: { code: r.error.code, path: r.error.path } });
  const items = madori.validate(r.doc).items.map((i) => [i.severity, i.code, i.message]);
  const b = madori.build(r.doc, { source: job.source });
  return JSON.stringify({
    resolved: { ok: enc(r.doc) },
    validate: { ok: { items } },
    build: b.ok ? { ok: enc(b.result) } : { error: { kind: "rejected" } },
  });
};`;

interface Job {
  op: "evaluate" | "changes";
  entry: string;
  files: Record<string, string>;
  source: string;
}

let context: vm.Context;

beforeAll(async () => {
  const out = await bundle({
    entryPoints: ["src/core/index.ts"],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "madori",
    write: false,
    logLevel: "silent",
  });
  // A fresh context has only the ECMAScript globals; TextEncoder and TextDecoder are the Web APIs the
  // core needs, present in every browser.
  context = vm.createContext({ TextEncoder, TextDecoder });
  vm.runInContext(out.outputFiles[0]!.text, context);
  vm.runInContext(RUN_JOB, context);
});

function runInSandbox(job: Job): ValueObject {
  context.jobJson = JSON.stringify(job);
  return parseFixtureJson(vm.runInContext("runJob(jobJson)", context) as string) as ValueObject;
}

function jobFrom(id: string, op: Job["op"], source: string): Job {
  const { entry, files } = fixture(id).input as ValueObject;
  return { op, entry: entry as string, files: files as Record<string, string>, source };
}

function expectFixtures(results: ValueObject, ids: { resolved: string; validate: string; build: string }): void {
  for (const [key, id] of Object.entries(ids)) {
    const f = fixture(id);
    expect(compareExpect(f, toExpect(results[key], f.kind)), key).toMatchObject({ match: true });
  }
}

describe("the core runs without Node (S70)", () => {
  it("has no Node globals in the sandbox", () => {
    expect(vm.runInContext("[typeof process, typeof require, typeof Buffer, typeof global]", context)).toEqual(
      Array(4).fill("undefined"),
    );
  });

  it("bundles for the browser and evaluates, validates, and builds minimal_1k.yaml in a bare context", () => {
    const results = runInSandbox(jobFrom("evaluate/example-minimal_1k.json", "evaluate", "minimal_1k.yaml"));
    expectFixtures(results, {
      resolved: "evaluate/example-minimal_1k.json",
      validate: "validate/example-minimal_1k.json",
      build: "build/example-minimal_1k.json",
    });
  });

  it("evaluates mansion.src.yaml, with its library import, SHA-256, and rules", () => {
    const job = jobFrom("evaluate/example-mansion.src.json", "evaluate", "mansion.resolved.yaml");
    expectFixtures(runInSandbox(job), {
      resolved: "evaluate/example-mansion.src.json",
      validate: "validate/example-build.mansion.resolved.json",
      build: "build/example-build.mansion.resolved.json",
    });

    const edited = { ...job, files: { ...job.files, "libs/maker_x.yaml": `${job.files["libs/maker_x.yaml"]}# edited\n` } };
    expect(runInSandbox(edited)).toMatchObject({ error: { code: "EVL-09" } });
  });

  it("applies apartment_reform.changes.yaml, checking its base's SHA-256", () => {
    const job = jobFrom("changes/example-apartment_reform.changes.json", "changes", "apartment_reform.resolved.yaml");
    expectFixtures(runInSandbox(job), {
      resolved: "changes/example-apartment_reform.changes.json",
      validate: "validate/example-build.apartment_reform.resolved.json",
      build: "build/example-build.apartment_reform.resolved.json",
    });

    const edited = { ...job, files: { ...job.files, "apartment.yaml": `${job.files["apartment.yaml"]}# edited\n` } };
    expect(runInSandbox(edited)).toEqual({ error: { code: "CHG-02", path: ["base"] } });
  });
});
