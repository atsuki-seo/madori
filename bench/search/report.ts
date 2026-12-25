import { loadavg } from "node:os";

export interface Measurement {
  readonly scenario: string;
  readonly step: string;
  readonly n?: number;
  readonly engine?: string;
  readonly threads?: number;
  readonly timesMs: readonly number[];
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly count?: number;
  readonly hitHash?: string;
  readonly budgetExceeded: number;
  readonly mismatches: number;
  readonly load1: number;
  readonly notes: readonly string[];
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)]!;
}

export function measurement(
  base: Omit<Measurement, "p50Ms" | "p99Ms" | "minMs" | "maxMs" | "load1" | "notes"> & { readonly notes?: readonly string[] },
): Measurement {
  const sorted = [...base.timesMs].sort((a, b) => a - b);
  return {
    ...base,
    p50Ms: percentile(sorted, 50),
    p99Ms: percentile(sorted, 99),
    minMs: sorted[0] ?? Number.NaN,
    maxMs: sorted[sorted.length - 1] ?? Number.NaN,
    load1: loadavg()[0] ?? Number.NaN,
    notes: base.notes ?? [],
  };
}
