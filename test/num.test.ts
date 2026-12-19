import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import toJsonAdapter from "../scripts/adapters/to_json.ts";
import { compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { joTenths, tsuboHundredths } from "../src/core/num/area.ts";
import { parseSourceText, type SourceMap } from "../src/core/evaluate/load.ts";
import { BEYOND_SPEC } from "../src/core/expr/limits.ts";
import { EvalError } from "../src/core/expr/value.ts";
import { decimalString, parseDecimal } from "../src/core/num/decimal.ts";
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

// Expected values are written by hand from the decimal text.
describe("the YAML reader reads numbers from their text (exact-literals S1-S4, S13)", () => {
  const read = (text: string): unknown => (parseSourceText(`v: ${text}\n`, []) as SourceMap).get("v");
  const rejection = (text: string): { code: string; message: string } => {
    try {
      parseSourceText(text, []);
    } catch (e) {
      if (e instanceof EvalError) return { code: e.code, message: e.message };
      throw e;
    }
    throw new Error(`${JSON.stringify(text)} was read`);
  };

  it("reads decimals that a double cannot hold (S1)", () => {
    expect(read("12345678901234567890.5")).toEqual(q("24691357802469135781/2"));
    expect(read("0.30000000000000001")).toEqual(q("30000000000000001/100000000000000000"));
    expect(read("12345678901234567.89")).toEqual(q("1234567890123456789/100"));
  });

  it.each<[string, bigint | string]>([
    ["0.1", "1/10"],
    ["1e3", 1000n],
    ["1.5e-3", "3/2000"],
    ["-0.0", 0n],
    ["+5", 5n],
    ["0o17", 15n],
    ["0x1F", 31n],
    [".5", "1/2"],
    ["5.", 5n],
    ["+.5", "1/2"],
    ["-.5", "-1/2"],
    ["+1.5", "3/2"],
    ["1E3", 1000n],
    ["1e+3", 1000n],
    ["5.e3", 5000n],
    [".5e-3", "1/2000"],
    ["1.e5", 100000n],
    ["00.5", "1/2"],
    ["1e00001", 10n],
    ["12.0", 12n],
  ])("reads %s, a number of the YAML 1.2 core schema (S2)", (text, want) => {
    expect(read(text)).toEqual(typeof want === "bigint" ? want : q(want));
  });

  it("keeps integers above 2^53", () => {
    expect(read("9007199254740993")).toBe(9007199254740993n);
    expect(read("-1208925819614629174706176")).toBe(-(2n ** 80n));
  });

  it.each(["1_000", "0b101", "1:30", "1_000.5", '"0.1"', "'1e400'"])("reads %s as a string (S3)", (text) => {
    expect(read(text)).toBe(text.replace(/^["']|["']$/g, ""));
  });

  it("reads a plain scalar over two lines, and numbers of YAML 1.1 under a %YAML 1.1 directive, as strings (S3)", () => {
    expect(read("1\n  .5")).toBe("1 .5");
    const doc = parseSourceText("%YAML 1.1\n---\nv: [1:30, 1_000.5, 0b101]\n", []) as SourceMap;
    expect(doc.get("v")).toEqual(["1:30", "1_000.5", "0b101"]);
  });

  it.each<[string, bigint | Rational]>([
    ["1e4000", 10n ** 4000n],
    ["-1e4000", -(10n ** 4000n)],
    ["1e-4000", Rational.of(1n, 10n ** 4000n)],
    ["1E+04000", 10n ** 4000n],
    ["0.001e4000", 10n ** 3997n],
  ])("reads %s, whose exponent is within ±4,000 (S4)", (text, want) => {
    expect(read(text)).toEqual(want);
  });

  // The bound counts the exponent as written, so 0.001e4002 (10^3999) and 1000e-4001 (10^-3998) are
  // beyond it too, and it is checked before 10^exponent is computed.
  it.each(["1e4001", "-1e4001", "1e-4001", "1e+004001", "1e010000", "0.001e4002", "1000e-4001", "1e1000000000", "1e100000000"])(
    "rejects %s, whose exponent is beyond ±4,000, with EVL-12 (S4)",
    (text) => {
      const r = rejection(`site: {v: ${text}}\n`);
      expect(r.code).toBe("EVL-12");
      expect(r.message).toContain(`the exponent of ${text} at line 1, column 11 is beyond ±4000`);
      expect(r.message).toContain(BEYOND_SPEC);
    },
  );

  it("rejects a huge exponent before computing the power: 1e100000000 within 200 ms (S4)", () => {
    const start = performance.now();
    expect(rejection("site: {v: 1e100000000}\n").code).toBe("EVL-12");
    expect(performance.now() - start).toBeLessThan(200);
  });

  it("rejects !!float 1e100000000 for its tag (S4)", () => {
    expect(rejection("v: !!float 1e100000000\n")).toEqual({
      code: "EVL-12",
      message: "documents use no anchors, aliases, or tags (found tag tag:yaml.org,2002:float)",
    });
  });

  it("reads exponents beyond a double's range exactly (S13)", () => {
    expect(read("1e400")).toBe(10n ** 400n);
    expect(read("1e-400")).toEqual(Rational.of(1n, 10n ** 400n));
    expect(read("2.5e-324")).toEqual(Rational.of(1n, 4n * 10n ** 323n));
  });

  it("leaves .inf, -.inf, and .nan as the doubles the evaluator rejects (S13)", () => {
    expect(read(".inf")).toBe(Number.POSITIVE_INFINITY);
    expect(read("-.inf")).toBe(Number.NEGATIVE_INFINITY);
    expect(read(".nan")).toBeNaN();
  });

  // digits * 10^(places - exponent) is the integer the digits make; Rational arithmetic, not the reader,
  // computes the check.
  it("reads seeded random decimals exactly (S1, S2)", () => {
    let seed = 20261219;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const digits = (n: number) => Array.from({ length: n }, () => String(next(10))).join("");
    for (let i = 0; i < 500; i++) {
      const sign = ["", "-", "+"][next(3)]!;
      const int = digits(1 + next(25));
      const frac = digits(next(25));
      const exponent = next(3) === 0 ? 0 : next(81) - 40;
      const text = `${sign}${int}.${frac}${exponent === 0 ? "" : `${["e", "E"][next(2)]}${exponent}`}`;
      const v = read(text);
      expect(typeof v === "bigint" || (v instanceof Rational && !v.isInteger()), text).toBe(true);
      const r = typeof v === "bigint" ? Rational.of(v) : (v as Rational);
      const k = frac.length - exponent;
      const scaled = k >= 0 ? r.mul(Rational.of(10n ** BigInt(k))) : r.div(Rational.of(10n ** BigInt(-k)));
      expect(scaled, text).toEqual(Rational.of(BigInt(sign + int + frac)));
    }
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
