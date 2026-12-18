// Double-precision helpers for the values SPEC 3.6 lets an implementation compute in double precision
// (areas with arcs, net interior areas, azimuths).
//
// SPEC 3.6 defines each such value as the mathematical value rounded by the fixed rule, so every step
// should give the double nearest to its mathematical value. JavaScript's Math.sin, Math.atan2 and the
// like are only "implementation-approximated" (V8 differs from glibc in the last unit for a few percent
// of arguments, and engines differ from each other), so they are replaced here by correctly rounded
// versions computed in double-double arithmetic (about 104 bits) and rounded once. The result does not
// depend on the JavaScript engine, and it agrees with the reference implementation (CPython on glibc,
// whose libm is correctly rounded in nearly all cases).
//
// `hypot` and `dist` follow CPython's `math.hypot`/`math.dist` algorithm step by step, because the
// reference's net interior area procedure uses them and their result is almost always, but not
// always, correctly rounded.

type DD = readonly [hi: number, lo: number];

function twoSum(a: number, b: number): DD {
  const s = a + b;
  const bb = s - a;
  return [s, a - (s - bb) + (b - bb)];
}

function quickTwoSum(a: number, b: number): DD {
  const s = a + b;
  return [s, b - (s - a)];
}

const SPLITTER = 134217729; // 2^27 + 1

function split(a: number): DD {
  const t = SPLITTER * a;
  const hi = t - (t - a);
  return [hi, a - hi];
}

// Exact product: a * b === p + e (Dekker; the same error term as fma(a, b, -p)).
function twoProd(a: number, b: number): DD {
  const p = a * b;
  const [ah, al] = split(a);
  const [bh, bl] = split(b);
  return [p, ah * bh - p + ah * bl + al * bh + al * bl];
}

function add(a: DD, b: DD): DD {
  const [s, e1] = twoSum(a[0], b[0]);
  const [t, f] = twoSum(a[1], b[1]);
  const [s2, e2] = quickTwoSum(s, e1 + t);
  return quickTwoSum(s2, e2 + f);
}

function neg(a: DD): DD {
  return [-a[0], -a[1]];
}

function mul(a: DD, b: DD): DD {
  const [p, e] = twoProd(a[0], b[0]);
  return quickTwoSum(p, e + (a[0] * b[1] + a[1] * b[0]));
}

function mulNum(a: DD, b: number): DD {
  const [p, e] = twoProd(a[0], b);
  return quickTwoSum(p, e + a[1] * b);
}

function div(a: DD, b: DD): DD {
  const q1 = a[0] / b[0];
  let r = add(a, neg(mulNum(b, q1)));
  const q2 = r[0] / b[0];
  r = add(r, neg(mulNum(b, q2)));
  const q3 = r[0] / b[0];
  return add(quickTwoSum(q1, q2), [q3, 0]);
}

function sqrtDD(a: DD): DD {
  if (a[0] <= 0) return [0, 0];
  const x = Math.sqrt(a[0]);
  const [p, e] = twoProd(x, x);
  const r = a[0] - p - e + a[1];
  return quickTwoSum(x, r / (2 * x));
}

// Taylor coefficients 1/n! for n = 0..31, in double-double.
const INV_FACT: DD[] = (() => {
  const out: DD[] = [[1, 0]];
  for (let n = 1; n <= 31; n++) out.push(div(out[n - 1]!, [n, 0]));
  return out;
})();

// sin and cos of a reduced argument |r| <= pi/4 + a little, by Taylor series to ~2^-110.
function sinCosSmall(r: DD): [DD, DD] {
  const r2 = mul(r, r);
  let s: DD = INV_FACT[29]!;
  for (let n = 27; n >= 1; n -= 2) s = add(mul(s, r2), n % 4 === 1 ? INV_FACT[n]! : neg(INV_FACT[n]!));
  let c: DD = INV_FACT[30]!;
  for (let n = 28; n >= 0; n -= 2) c = add(mul(c, r2), n % 4 === 0 ? INV_FACT[n]! : neg(INV_FACT[n]!));
  return [mul(s, r), c];
}

// pi/2 split into pieces whose integer multiples are exact (fdlibm's constants): about 150 bits.
const PIO2_1 = 1.57079632673412561417e0;
const PIO2_2 = 6.0771005063039659766e-11;
const PIO2_3 = 2.0222662487111664558e-21;
const PIO2_3T = 8.47842766036889956997e-32;
const TWO_OVER_PI = 6.36619772367581382433e-1;

function sinCosDD(x: DD): [DD, DD] {
  const k = Math.round(x[0] * TWO_OVER_PI);
  let r = x;
  if (k !== 0) {
    r = add(r, [-k * PIO2_1, 0]);
    r = add(r, [-k * PIO2_2, 0]);
    r = add(r, [-k * PIO2_3, 0]);
    r = add(r, [-k * PIO2_3T, 0]);
  }
  const [s, c] = sinCosSmall(r);
  switch (((k % 4) + 4) % 4) {
    case 0:
      return [s, c];
    case 1:
      return [c, neg(s)];
    case 2:
      return [neg(s), neg(c)];
    default:
      return [neg(c), s];
  }
}

function round(a: DD): number {
  return a[0] + a[1];
}

// Arguments of trigonometric functions here are angles of arcs and edges (|x| < 16); beyond that the
// two-piece reduction above would lose bits, so fall back to the engine.
const REDUCTION_LIMIT = 1e6;

export function sin(x: number): number {
  if (x === 0 || !Number.isFinite(x) || Math.abs(x) > REDUCTION_LIMIT) return Math.sin(x);
  return round(sinCosDD([x, 0])[0]);
}

export function cos(x: number): number {
  if (!Number.isFinite(x) || Math.abs(x) > REDUCTION_LIMIT) return Math.cos(x);
  return round(sinCosDD([x, 0])[1]);
}

// atan2 of double-double arguments: one Newton step on y cos z - x sin z = 0 from the engine's value.
function atan2DD(y: DD, x: DD): DD {
  const z0 = Math.atan2(y[0], x[0]);
  const [s, c] = sinCosDD([z0, 0]);
  const num = add(mul(y, c), neg(mul(x, s)));
  const den = x[0] * c[0] + y[0] * s[0];
  return add([z0, 0], div(num, [den, 0]));
}

export function atan2(y: number, x: number): number {
  if (y === 0 || x === 0 || !Number.isFinite(x) || !Number.isFinite(y)) return Math.atan2(y, x);
  return round(atan2DD([y, 0], [x, 0]));
}

// 1 - v * v in double-double.
function oneMinusSquare(v: number): DD {
  const a = Math.abs(v);
  // For |v| >= 0.5, 1 - |v| is exact (Sterbenz), so (1 - |v|)(1 + |v|) keeps every bit.
  if (a >= 0.5) return mul([1 - a, 0], twoSum(1, a));
  return add([1, 0], neg(twoProd(v, v)));
}

export function asin(v: number): number {
  if (v === 0 || !(Math.abs(v) < 1)) return Math.asin(v);
  return round(atan2DD([v, 0], sqrtDD(oneMinusSquare(v))));
}

export function acos(v: number): number {
  if (!(Math.abs(v) < 1)) return Math.acos(v);
  return round(atan2DD(sqrtDD(oneMinusSquare(v)), [v, 0]));
}

// CPython's math.degrees: x * (180 / pi) with the constant rounded once.
const RAD_TO_DEG = 180 / Math.PI;

export function degrees(x: number): number {
  return x * RAD_TO_DEG;
}

const exponentView = new DataView(new ArrayBuffer(8));

// The binary exponent e of frexp (x = m * 2^e, 0.5 <= m < 1) for a positive normal double.
function frexpExponent(x: number): number {
  exponentView.setFloat64(0, x);
  return ((exponentView.getUint16(0) >> 4) & 0x7ff) - 1022;
}

const DBL_MIN = 2.2250738585072014e-308;

// CPython's vector_norm (Modules/mathmodule.c) for two coordinates: a scaled sum of squares kept in
// extended precision, then one differential correction of the square root.
function vectorNorm(a: number, b: number): number {
  const max = Math.max(a, b);
  if (max === Infinity) return max;
  if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
  if (max === 0) return 0;
  if (max < DBL_MIN) return DBL_MIN * vectorNorm(a / DBL_MIN, b / DBL_MIN);
  const maxE = frexpExponent(max);
  const scale = 2 ** -maxE;
  let csum = 1;
  let frac1 = 0;
  let frac2 = 0;
  for (const v of [a, b]) {
    const x = v * scale;
    const [prHi, prLo] = twoProd(x, x);
    const [smHi, smLo] = quickTwoSum(csum, prHi);
    csum = smHi;
    frac1 += prLo;
    frac2 += smLo;
  }
  let h = Math.sqrt(csum - 1 + (frac1 + frac2));
  const [prHi, prLo] = twoProd(-h, h);
  const [smHi, smLo] = quickTwoSum(csum, prHi);
  csum = smHi;
  frac1 += prLo;
  frac2 += smLo;
  const x = csum - 1 + (frac1 + frac2);
  h += x / (2 * h);
  return h / scale;
}

export function hypot(x: number, y: number): number {
  return vectorNorm(Math.abs(x), Math.abs(y));
}

export function dist(p: readonly [number, number], q: readonly [number, number]): number {
  return vectorNorm(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]));
}

// Python's float `%`: the result takes the sign of the divisor.
export function pyMod(x: number, m: number): number {
  let r = x % m;
  if (r !== 0 && r < 0 !== m < 0) r += m;
  else if (r === 0) r = m < 0 ? -0 : 0;
  return r;
}

// SPEC 3.6: round half up (0.5 goes up).
export function roundHalfUp(v: number): number {
  return Math.floor(v + 0.5);
}
