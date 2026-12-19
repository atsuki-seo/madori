import { Rational } from "./rational.ts";

// A decimal literal: the integer its digits make, how many of them follow the point, and its written
// exponent. Its value is digits * 10^(exponent - places).
interface DecimalLiteral {
  readonly digits: bigint;
  readonly places: bigint;
  readonly exponent: bigint;
}

// The decimal forms of the YAML 1.2 core schema (`-1`, `+1.5`, `.5`, `5.`, `1.5e-3`, `1E3`), which
// include those of expressions.
const DECIMAL = /^([-+]?)(?=\.?[0-9])([0-9]*)(?:\.([0-9]*))?(?:[eE]([-+]?[0-9]+))?$/;

export function readDecimal(text: string): DecimalLiteral | undefined {
  const m = DECIMAL.exec(text);
  if (!m) return undefined;
  const [, sign = "", int = "", frac = "", exp = "0"] = m;
  return { digits: BigInt(sign + int + frac), places: BigInt(frac.length), exponent: BigInt(exp) };
}

// Takes time and memory in proportion to the exponent; a caller reading untrusted text bounds it first.
export function decimalValue({ digits, places, exponent }: DecimalLiteral): Rational {
  const shift = exponent - places;
  return shift >= 0n ? Rational.of(digits * 10n ** shift) : Rational.of(digits, 10n ** -shift);
}

export function parseDecimal(text: string): Rational | undefined {
  const literal = readDecimal(text);
  return literal === undefined ? undefined : decimalValue(literal);
}

export function decimalString(r: Rational): string | undefined {
  let d = r.den;
  let twos = 0;
  let fives = 0;
  while (d % 2n === 0n) {
    d /= 2n;
    twos++;
  }
  while (d % 5n === 0n) {
    d /= 5n;
    fives++;
  }
  if (d !== 1n) return undefined;
  const places = twos > fives ? twos : fives;
  if (places === 0) return r.num.toString();
  const scaled = (r.num * 10n ** BigInt(places)) / r.den;
  const sign = scaled < 0n ? "-" : "";
  const digits = (scaled < 0n ? -scaled : scaled).toString().padStart(places + 1, "0");
  return `${sign}${digits.slice(0, -places)}.${digits.slice(-places)}`;
}
