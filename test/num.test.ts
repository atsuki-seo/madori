import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import toJsonAdapter from "../scripts/adapters/to_json.ts";
import { compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { joTenths, tsuboHundredths } from "../src/core/num/area.ts";
import { decimalString, parseDecimal, rationalFromYaml } from "../src/core/num/decimal.ts";
import { Rational } from "../src/core/num/rational.ts";

const q = (text: string): Rational => {
  const [n, d = "1"] = text.split("/");
  return Rational.of(BigInt(n!), BigInt(d));
};
const dec = (text: string): Rational => parseDecimal(text)!;

describe("Rational", () => {
  it("normalizes sign and common factors", () => {
    expect(Rational.of(2n, -4n)).toEqual(q("-1/2"));
    expect(Rational.of(0n, -5n)).toEqual(Rational.ZERO);
    expect(Rational.of(6n, 3n).isInteger()).toBe(true);
    expect(() => Rational.of(1n, 0n)).toThrow(RangeError);
  });

  it("computes exactly", () => {
    expect(q("1/3").add(q("1/6"))).toEqual(q("1/2"));
    expect(q("1/3").mul(q("3"))).toEqual(Rational.ONE);
    expect(q("1/3").sub(q("1/2"))).toEqual(q("-1/6"));
    expect(q("2/3").div(q("-4/9"))).toEqual(q("-3/2"));
    expect(dec("0.1").add(dec("0.2")).equals(dec("0.3"))).toBe(true);
    expect(q("1/3").compare(q("333/1000"))).toBe(1);
    const big = 2n ** 200n + 1n;
    expect(Rational.of(big).add(Rational.ONE).num).toBe(big + 1n);
  });

  it("floor-divides and takes the remainder with the divisor's sign (S8)", () => {
    const cases: [string, string, string, string][] = [
      ["7", "2", "3", "1"],
      ["-7", "2", "-4", "1"],
      ["7", "-2", "-4", "-1"],
      ["-7", "-2", "3", "-1"],
      ["15/2", "9/4", "3", "3/4"],
      ["-15/2", "9/4", "-4", "3/2"],
    ];
    for (const [a, b, fd, m] of cases) {
      expect(q(a).floorDiv(q(b)), `${a} // ${b}`).toEqual(q(fd));
      expect(q(a).mod(q(b)), `${a} % ${b}`).toEqual(q(m));
    }
  });

  it("rounds to integers (S12)", () => {
    const cases: [string, string, string, string][] = [
      ["-5/2", "-3", "-2", "-2"],
      ["5/2", "2", "3", "3"],
      ["-1/2", "-1", "0", "0"],
      ["1/2", "0", "1", "1"],
      ["-3/2", "-2", "-1", "-1"],
      ["4", "4", "4", "4"],
    ];
    for (const [x, floor, ceil, half] of cases) {
      expect(q(x).floor(), `floor(${x})`).toEqual(q(floor));
      expect(q(x).ceil(), `ceil(${x})`).toEqual(q(ceil));
      expect(q(x).roundHalfUp(), `round_half_up(${x})`).toEqual(q(half));
    }
    expect(dec("0.49999999999999999999").roundHalfUp()).toEqual(Rational.ZERO);
    expect(dec("9007199254740992.5").roundHalfUp()).toEqual(q("9007199254740993"));
  });
});

describe("rationalFromYaml (S2)", () => {
  it("reads decimals by their shortest text", () => {
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].forEach((x, i) => {
      expect(rationalFromYaml(x), String(x)).toEqual(Rational.of(BigInt(i + 1), 10n));
    });
    expect(rationalFromYaml(1e21)).toEqual(Rational.of(10n ** 21n));
    expect(rationalFromYaml(1.5e-7)).toEqual(Rational.of(15n, 10n ** 8n));
    expect(rationalFromYaml(-2.25)).toEqual(q("-9/4"));
    expect(rationalFromYaml(-0)).toEqual(Rational.ZERO);
  });

  it("keeps integers above 2^53", () => {
    expect(rationalFromYaml(9007199254740993n)).toEqual(q("9007199254740993"));
    expect(rationalFromYaml(-(2n ** 80n))).toEqual(Rational.of(-(2n ** 80n)));
  });

  it("rejects non-finite numbers", () => {
    expect(() => rationalFromYaml(Number.NaN)).toThrow(RangeError);
    expect(() => rationalFromYaml(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("decimalString (S15)", () => {
  it("writes integers and finite decimals exactly", () => {
    expect(decimalString(q("5"))).toBe("5");
    expect(decimalString(q("-12"))).toBe("-12");
    expect(decimalString(q("1/4"))).toBe("0.25");
    expect(decimalString(q("-1/8"))).toBe("-0.125");
    expect(decimalString(q("-1/2"))).toBe("-0.5");
    expect(decimalString(q("1/20"))).toBe("0.05");
    expect(decimalString(q("1/1024"))).toBe("0.0009765625");
    expect(decimalString(q("1000000000000000000876/25"))).toBe("40000000000000000035.04");
    expect(decimalString(q("200000000000000000005/2"))).toBe("100000000000000000002.5");
  });

  it("refuses other fractions", () => {
    expect(decimalString(q("1/3"))).toBeUndefined();
    expect(decimalString(q("1/6"))).toBeUndefined();
    expect(decimalString(q("7/30"))).toBeUndefined();
  });
});

describe("tatami and tsubo counts (S60)", () => {
  const TATAMI = 1_620_000n;
  const TSUBO = 3_025n;

  it("truncates tatami tenths at each boundary", () => {
    expect(joTenths(0n, TATAMI)).toBe(0n);
    expect(joTenths(161_999n, TATAMI)).toBe(0n);
    expect(joTenths(162_000n, TATAMI)).toBe(1n);
    expect(joTenths(162_001n, TATAMI)).toBe(1n);
    expect(joTenths(242_999n, TATAMI)).toBe(1n);
    expect(joTenths(243_000n, TATAMI)).toBe(1n);
    expect(joTenths(323_999n, TATAMI)).toBe(1n);
    expect(joTenths(324_000n, TATAMI)).toBe(2n);
    expect(joTenths(10_000_000n, TATAMI)).toBe(61n);
  });

  it("truncates tsubo hundredths at each boundary", () => {
    expect(tsuboHundredths(0n, TSUBO)).toBe(0n);
    expect(tsuboHundredths(3_999_999n, TSUBO)).toBe(120n);
    expect(tsuboHundredths(4_000_000n, TSUBO)).toBe(121n);
    expect(tsuboHundredths(4_000_001n, TSUBO)).toBe(121n);
    expect(tsuboHundredths(10_000_000n, TSUBO)).toBe(302n);
    expect(tsuboHundredths(10n ** 12n, TSUBO)).toBe(30_250_000n);
  });
});

describe("to_json fixtures", () => {
  const dir = "conformance/fixtures/to_json";
  const diverged = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

  it("exist", () => expect(files.length).toBeGreaterThan(0));

  it.each(files)("%s", (file) => {
    const id = `to_json/${file}`;
    const fixture = parseFixture(id, readFileSync(join(dir, file), "utf8"));
    const verdict = compareResult(fixture, toJsonAdapter(fixture.input));
    if (diverged.has(id)) expect(verdict.match).toBe(false);
    else expect(verdict.match ? "match" : verdict.reason).toBe("match");
  });
});
