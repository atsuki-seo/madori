import { Rational } from "../num/rational.ts";

// `Number(num) / Number(den)` rounds three times and is NaN once both parts pass 2^1024. A quotient of
// at least 55 bits whose lowest bit marks a dropped remainder makes `Number` round once, as it would
// round the exact value. The exact core (src/core/num) holds no doubles, so this lives here.
export function nearestDouble(r: Rational): number {
  const a = r.num < 0n ? -r.num : r.num;
  if (a === 0n) return 0;
  const shift = 55 - (bitLength(a) - bitLength(r.den));
  const [n, d] = shift >= 0 ? [a << BigInt(shift), r.den] : [a, r.den << BigInt(-shift)];
  let q = n / d;
  if (q * d !== n) q |= 1n;
  const x = Number(q) * 2 ** -shift;
  return r.num < 0n ? -x : x;
}

function bitLength(a: bigint): number {
  const hex = a.toString(16);
  return hex.length * 4 - (Math.clz32(Number.parseInt(hex[0]!, 16)) - 28);
}

export function toDouble(v: unknown): number | undefined {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Rational) return nearestDouble(v);
  return undefined;
}
