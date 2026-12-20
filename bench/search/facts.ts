import { evaluateInto, type RunOptions } from "./columnar.ts";
import type { Budget, Corpus, ShapeFact, ShapeFacts, ShapePattern } from "./model.ts";
import { factKey } from "./shape.ts";

export function noFacts(c: Pick<Corpus, "generation" | "n">): ShapeFacts {
  return { generation: c.generation, n: c.n, byKey: new Map() };
}

export function withFact(facts: ShapeFacts, pattern: ShapePattern, fact: ShapeFact): ShapeFacts {
  const words = (facts.n + 31) >>> 5;
  if (fact.T.length !== words || fact.U.length !== words) throw new Error(`a fact over ${facts.n} rows needs ${words} words per bitset`);
  return { ...facts, byKey: new Map([...facts.byKey, [factKey(pattern), fact]]) };
}

export function newFact(n: number, shared: boolean): ShapeFact {
  const bytes = ((n + 31) >>> 5) * 4;
  const make = (): Uint32Array => new Uint32Array(shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
  return { T: make(), U: make() };
}

export function promote(c: Corpus, pattern: ShapePattern, budget: Budget, opts: Omit<RunOptions, "range" | "facts"> = {}): ShapeFact {
  const fact = newFact(c.n, false);
  evaluateInto(c, { id: "promote", where: { op: "shape", pattern } }, budget, fact, { ...opts, hitHash: false });
  return fact;
}

export function factBytes(fact: ShapeFact): number {
  return fact.T.byteLength + fact.U.byteLength;
}
