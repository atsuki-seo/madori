import { Rational } from "./rational.ts";

const DECIMAL = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:e([+-]?[0-9]+))?$/;

export function parseDecimal(text: string): Rational | undefined {
  const m = DECIMAL.exec(text);
  if (!m) return undefined;
  const [, sign = "", int = "", frac = "", exp = "0"] = m;
  const digits = BigInt(sign + int + frac);
  const shift = BigInt(exp) - BigInt(frac.length);
  return shift >= 0n ? Rational.of(digits * 10n ** shift) : Rational.of(digits, 10n ** -shift);
}

// A YAML decimal arrives as a double; its shortest round-trip text is the decimal the author wrote.
export function rationalFromYaml(x: bigint | number): Rational {
  if (typeof x === "bigint") return Rational.of(x);
  const r = parseDecimal(String(x));
  if (r === undefined) throw new RangeError(`not a finite number: ${x}`);
  return r;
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
