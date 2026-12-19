export function floorDivInt(a: bigint, b: bigint): bigint {
  if (b === 0n) throw new RangeError("division by zero");
  const q = a / b;
  return (a % b !== 0n) && ((a < 0n) !== (b < 0n)) ? q - 1n : q;
}

export function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export class Rational {
  static readonly ZERO = new Rational(0n, 1n);
  static readonly ONE = new Rational(1n, 1n);
  static readonly HALF = new Rational(1n, 2n);

  private constructor(
    readonly num: bigint,
    readonly den: bigint,
  ) {}

  static of(num: bigint, den: bigint = 1n): Rational {
    if (den === 0n) throw new RangeError("zero denominator");
    if (den < 0n) [num, den] = [-num, -den];
    const g = gcd(num, den);
    return new Rational(num / g, den / g);
  }

  add(b: Rational): Rational {
    return Rational.of(this.num * b.den + b.num * this.den, this.den * b.den);
  }

  sub(b: Rational): Rational {
    return Rational.of(this.num * b.den - b.num * this.den, this.den * b.den);
  }

  mul(b: Rational): Rational {
    return Rational.of(this.num * b.num, this.den * b.den);
  }

  div(b: Rational): Rational {
    return Rational.of(this.num * b.den, this.den * b.num);
  }

  neg(): Rational {
    return new Rational(-this.num, this.den);
  }

  abs(): Rational {
    return this.num < 0n ? this.neg() : this;
  }

  compare(b: Rational): -1 | 0 | 1 {
    const l = this.num * b.den;
    const r = b.num * this.den;
    return l < r ? -1 : l > r ? 1 : 0;
  }

  equals(b: Rational): boolean {
    return this.num === b.num && this.den === b.den;
  }

  isZero(): boolean {
    return this.num === 0n;
  }

  isInteger(): boolean {
    return this.den === 1n;
  }

  floor(): Rational {
    return new Rational(floorDivInt(this.num, this.den), 1n);
  }

  ceil(): Rational {
    return new Rational(-floorDivInt(-this.num, this.den), 1n);
  }

  roundHalfUp(): Rational {
    return this.add(Rational.HALF).floor();
  }

  floorDiv(b: Rational): Rational {
    return this.div(b).floor();
  }

  mod(b: Rational): Rational {
    return this.sub(b.mul(this.floorDiv(b)));
  }

  toString(): string {
    return this.den === 1n ? `${this.num}` : `${this.num}/${this.den}`;
  }
}
