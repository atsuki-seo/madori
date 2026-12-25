import { BudgetExceeded, HitHasher } from "./model.ts";
import type { Budget, Pred, Query, QueryResult, Shape, ShapePattern, UnitRecord } from "./model.ts";

type Tri = boolean | null;

class Steps {
  #n = 0;
  constructor(
    readonly queryId: string,
    readonly deadline: number,
  ) {}
  step(): void {
    if (this.#n++ % 65536 === 0 && performance.now() > this.deadline) throw new BudgetExceeded(this.queryId);
  }
}

function evalPred(p: Pred, r: UnitRecord, steps: Steps): Tri {
  switch (p.op) {
    case "and": {
      let unknown = false;
      for (const child of p.of) {
        const v = evalPred(child, r, steps);
        if (v === false) return false;
        if (v === null) unknown = true;
      }
      return unknown ? null : true;
    }
    case "or": {
      let unknown = false;
      for (const child of p.of) {
        const v = evalPred(child, r, steps);
        if (v === true) return true;
        if (v === null) unknown = true;
      }
      return unknown ? null : false;
    }
    case "not": {
      const v = evalPred(p.of, r, steps);
      return v === null ? null : !v;
    }
    case "known":
      return r[p.field] !== null;
    case "in": {
      const v = r[p.field];
      return v === null ? null : p.values.includes(v);
    }
    case "range": {
      const v: number | null = r[p.field];
      if (v === null) return null;
      return (p.min === undefined || v >= p.min) && (p.max === undefined || v <= p.max);
    }
    case "is": {
      const v = r[p.field];
      return v === null ? null : v === p.value;
    }
    case "hasAll":
      return p.values.every((f) => r.features.includes(f));
    case "hasAny":
      return p.values.some((f) => r.features.includes(f));
    case "shape":
      return evalPattern(p.pattern, r.shape, steps);
  }
}

function evalPattern(p: ShapePattern, s: Shape, steps: Steps): boolean {
  steps.step();
  switch (p.kind) {
    case "noLink":
      return !s.links.some(([a, b]) => {
        steps.step();
        const ka = s.kinds[a] as string;
        const kb = s.kinds[b] as string;
        return (p.from.includes(ka) && p.to.includes(kb)) || (p.from.includes(kb) && p.to.includes(ka));
      });
    case "reachAvoiding": {
      const isTarget = (i: number): boolean => p.targets.includes(s.kinds[i] as string);
      const targets = s.kinds.map((_, i) => i).filter(isTarget);
      if (targets.length === 0) return false;
      const expandable = new Set<number>([0]);
      for (let changed = true; changed; ) {
        changed = false;
        for (const [a, b] of s.links) {
          steps.step();
          for (const [from, to] of [
            [a, b],
            [b, a],
          ] as const) {
            if (expandable.has(from) && !expandable.has(to) && !isTarget(to) && !p.avoid.includes(s.kinds[to] as string)) {
              expandable.add(to);
              changed = true;
            }
          }
        }
      }
      return targets.every(
        (t) =>
          t === 0 ||
          s.links.some(([a, b]) => {
            steps.step();
            return (a === t && expandable.has(b)) || (b === t && expandable.has(a));
          }),
      );
    }
    case "cycle": {
      const edges = new Set<string>();
      const touched = new Set<number>();
      for (const [a, b] of s.links) {
        if (a === 0 || b === 0) continue;
        if (a === b) return true;
        edges.add(Math.min(a, b) + ":" + Math.max(a, b));
        touched.add(a);
        touched.add(b);
      }
      const neighbours = new Map<number, number[]>();
      for (const e of edges) {
        const [a, b] = e.split(":").map(Number) as [number, number];
        neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
        neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
      }
      const seen = new Set<number>();
      let components = 0;
      for (const start of touched) {
        if (seen.has(start)) continue;
        components++;
        const stack = [start];
        seen.add(start);
        while (stack.length > 0) {
          const v = stack.pop() as number;
          for (const w of neighbours.get(v) ?? []) {
            steps.step();
            if (!seen.has(w)) {
              seen.add(w);
              stack.push(w);
            }
          }
        }
      }
      return edges.size > touched.size - components;
    }
    case "clique": {
      const nodes = s.kinds.map((_, i) => i).filter((i) => s.kinds[i] === p.of);
      const linked = new Set<string>();
      for (const [a, b] of s.links) {
        if (a !== b) linked.add(Math.min(a, b) + ":" + Math.max(a, b));
      }
      const chosen: number[] = [];
      const choose = (from: number): boolean => {
        if (chosen.length === p.size) {
          steps.step();
          for (let i = 0; i < chosen.length; i++) {
            for (let j = i + 1; j < chosen.length; j++) {
              if (!linked.has((chosen[i] as number) + ":" + (chosen[j] as number))) return false;
            }
          }
          return true;
        }
        for (let i = from; i < nodes.length; i++) {
          chosen.push(nodes[i] as number);
          const found = choose(i + 1);
          chosen.pop();
          if (found) return true;
        }
        return false;
      };
      return choose(0);
    }
  }
}

export function runOracle(records: Iterable<UnitRecord>, q: Query, budget: Budget): QueryResult {
  const steps = new Steps(q.id, budget.deadline);
  const hits: { id: number; key: number | null }[] = [];
  for (const r of records) {
    steps.step();
    if (evalPred(q.where, r, steps) === true) {
      hits.push({ id: r.id, key: q.orderBy === undefined ? null : r[q.orderBy.field] });
    }
  }
  const sign = q.orderBy?.dir === "desc" ? -1 : 1;
  hits.sort((a, b) => {
    if (a.key !== b.key) {
      if (a.key === null) return 1;
      if (b.key === null) return -1;
      return sign * (a.key - b.key);
    }
    return a.id - b.id;
  });
  const hasher = new HitHasher();
  for (const h of hits) hasher.add(h.id);
  return {
    count: hits.length,
    ids: hits.slice(Math.max(0, q.offset), Math.max(0, q.offset) + Math.max(0, q.limit)).map((h) => h.id),
    hitHash: hasher.digest(),
  };
}
