function sign(v: bigint): -1 | 0 | 1 {
  return v < 0n ? -1 : v > 0n ? 1 : 0;
}

// The sign of a * sqrt(d) + b for d >= 0, exactly: lengths of straight edges are square roots of
// integers (SPEC 8.2 asks for exact tests).
export function signSurd(a: bigint, d: bigint, b: bigint): -1 | 0 | 1 {
  if (a === 0n || d === 0n) return sign(b);
  const sa = sign(a);
  const sb = sign(b);
  if (sb === 0 || sa === sb) return sa;
  const diff = a * a * d - b * b;
  return diff === 0n ? 0 : diff > 0n ? sa : sb;
}
