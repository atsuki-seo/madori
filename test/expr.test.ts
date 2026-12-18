import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import exprAdapter from "../scripts/adapters/expr.ts";
import { compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import { evalExpr, toJson } from "../src/core/expr/eval.ts";
import { type Env, EvalError, type Path, type Value } from "../src/core/expr/value.ts";
import { decimalString } from "../src/core/num/decimal.ts";
import { Rational } from "../src/core/num/rational.ts";

function attempt<T>(run: () => T): T | { code: string; path: Path } {
  try {
    return run();
  } catch (err) {
    if (err instanceof EvalError) return { code: err.code, path: err.path };
    throw err;
  }
}

const run = (src: string, env: Env = {}) => attempt(() => evalExpr(src, env, []));

const shown = (src: string, env: Env = {}): string | boolean | Value => {
  const v = run(src, env);
  return v instanceof Rational ? v.toString() : (v as Value);
};

const code = (src: string, env: Env = {}): string | undefined => {
  const v = run(src, env);
  return v !== null && typeof v === "object" && "code" in v ? (v.code as string) : undefined;
};

const n = (text: string): Rational => {
  const [a, b = "1"] = text.split("/");
  return Rational.of(BigInt(a!), BigInt(b));
};

describe("numbers are exact (S2)", () => {
  it("adds decimals exactly", () => {
    expect(shown("0.1 + 0.2 == 0.3")).toBe(true);
    expect(shown("0.1 * 3")).toBe("3/10");
    expect(shown("1/3 + 1/3 + 1/3")).toBe("1");
  });

  it("keeps integer literals above 2^53", () => {
    expect(shown("9007199254740993")).toBe("9007199254740993");
    expect(shown("9007199254740993 - 9007199254740992")).toBe("1");
    expect(toJson(evalExpr("9007199254740993", {}, []), [])).toBe(9007199254740993n);
  });
});

describe("grammar (S7)", () => {
  it("parses by precedence", () => {
    expect(shown("2 + 3 * 4")).toBe("14");
    expect(shown("(2 + 3) * 4")).toBe("20");
    expect(shown("-2 * -3")).toBe("6");
    expect(shown("10 - 4 - 3")).toBe("3");
    expect(shown("12 / 3 / 2")).toBe("2");
    expect(shown("not true or true")).toBe(true);
    expect(shown("not 1 < 2")).toBe(false);
    expect(shown('"a\\"b"')).toBe('a"b');
  });

  it("rejects what the grammar does not allow", () => {
    for (const src of ["1 < 2 < 3", "1 == 1 == true", "1 +", "(1", "1 2", "", "   ", "a.", "a.1", "1e3", ".5", "@", '"abc', "f(1,)", "true(1)"]) {
      expect(code(src, { a: Rational.ONE }), JSON.stringify(src)).toBe("EVL-01");
    }
  });
});

describe("// and % (S8)", () => {
  it("floor-divide for all four sign combinations", () => {
    expect(shown("7 // 2")).toBe("3");
    expect(shown("-7 // 2")).toBe("-4");
    expect(shown("7 // -2")).toBe("-4");
    expect(shown("-7 // -2")).toBe("3");
  });

  it("take the divisor's sign for all four sign combinations", () => {
    expect(shown("7 % 2")).toBe("1");
    expect(shown("-7 % 2")).toBe("1");
    expect(shown("7 % -2")).toBe("-1");
    expect(shown("-7 % -2")).toBe("-1");
    expect(shown("7.5 % 2.25")).toBe("3/4");
  });
});

describe("errors on division by zero (S9)", () => {
  it.each(["1/0", "1//0", "1%0", "1/(1-1)", "0/0"])("%s", (src) => expect(code(src)).toBe("EVL-03"));
});

describe("errors on mixed kinds (S10)", () => {
  it.each(["1 + true", '1 == "a"', "true == 1", "not 1", "-true", "1 and true", "true < false", '"a" < "b"', "if(1, 2, 3)"])(
    "%s",
    (src) => expect(code(src)).toBe("EVL-03"),
  );

  it("reports unknown values with EVL-15", () => {
    expect(code("u == 1", { u: null })).toBe("EVL-15");
    expect(code("u + 1", { u: null })).toBe("EVL-15");
  });
});

// The reference implementation compares nested values with Python's ==, where True == 1 (plan section 8).
describe("nested values compare kinds strictly", () => {
  const env: Env = {
    one: [Rational.ONE],
    yes: [true],
    one_again: [n("10/10")],
    map_one: { x: Rational.ONE },
    map_yes: { x: true },
    nested_zero: [[Rational.ZERO]],
    nested_no: [[false]],
  };

  it("a list or map holding 1 differs from one holding true", () => {
    expect(shown("one == yes", env)).toBe(false);
    expect(shown("one != yes", env)).toBe(true);
    expect(shown("map_one == map_yes", env)).toBe(false);
    expect(shown("nested_zero == nested_no", env)).toBe(false);
  });

  it("lists of equal numbers are equal", () => {
    expect(shown("one == one_again", env)).toBe(true);
  });
});

// The reference implementation accepts any Unicode digit (Python's \d); SPEC 5.3's grammar has ASCII
// digits only (plan section 8).
describe("digits are ASCII only", () => {
  it.each(["١ + 1", "１ + 1", "१", "1٠", "x١"])("%s is a syntax error (EVL-01)", (src) => {
    expect(code(src, { x: Rational.ONE })).toBe("EVL-01");
  });

  it("years_since rejects dates written with other digits (EVL-03)", () => {
    expect(code('years_since("２０１９-12")', { as_of: "2026-12-14" })).toBe("EVL-03");
    expect(code('years_since("2019-١٢")', { as_of: "2026-12-14" })).toBe("EVL-03");
    expect(code('years_since("2019-12")', { as_of: "２０２６-12-14" })).toBe("EVL-03");
    expect(shown('years_since("2019-12")', { as_of: "2026-12-14" })).toBe("7");
  });
});

describe("short-circuit evaluation (S11)", () => {
  it("does not evaluate the right side once the result is known", () => {
    expect(shown("false and 1/0 == 1")).toBe(false);
    expect(shown("true or 1/0 == 1")).toBe(true);
    expect(shown("false and zz")).toBe(false);
  });

  it("does not evaluate the branch if() does not take", () => {
    expect(shown("if(true, 1, 1/0)")).toBe("1");
    expect(shown("if(false, 1/0, 2)")).toBe("2");
    expect(shown("if(false, zz, 2)")).toBe("2");
  });

  it("evaluates the right side when needed", () => {
    expect(code("true and 1/0 == 1")).toBe("EVL-03");
    expect(code("false or zz")).toBe("EVL-02");
  });
});

describe("functions (S12)", () => {
  it("compute min, max, and abs", () => {
    expect(shown("min(3, 1/2, 2)")).toBe("1/2");
    expect(shown("max(-1, -2)")).toBe("-1");
    expect(shown("max(1/3, 0.3) - min(-1/3, -0.3)")).toBe("2/3");
    expect(shown("abs(-3/2)")).toBe("3/2");
  });

  it("round negatives and halves", () => {
    expect(shown("floor(-2.5)")).toBe("-3");
    expect(shown("ceil(-2.5)")).toBe("-2");
    expect(shown("round_half_up(2.5)")).toBe("3");
    expect(shown("round_half_up(-2.5)")).toBe("-2");
    expect(shown("round_half_up(-1.5)")).toBe("-1");
    expect(shown("round_half_up(-0.5)")).toBe("0");
    expect(shown("round_half_up(0.49999999999999999999)")).toBe("0");
    expect(shown("round_half_up(9007199254740992.5)")).toBe("9007199254740993");
  });
});

describe("years_since (S13)", () => {
  const asOf = (d: string): Env => ({ as_of: d });

  it("counts full years up to as_of", () => {
    expect(shown('years_since("2019-12-14")', asOf("2026-12-14"))).toBe("7");
    expect(shown('years_since("2019-12-15")', asOf("2026-12-14"))).toBe("6");
    expect(shown('years_since("2024-02-29")', asOf("2025-02-28"))).toBe("0");
  });

  it("takes YYYY-MM as the first of the month", () => {
    expect(shown('years_since("2019-12")', asOf("2026-12-01"))).toBe("7");
    expect(shown('years_since("2019-12")', asOf("2026-11-30"))).toBe("6");
  });

  it("needs as_of and date strings", () => {
    expect(code('years_since("2019-12-14")')).toBe("EVL-11");
    expect(code("years_since(2019)", asOf("2026-12-14"))).toBe("EVL-03");
    expect(code('years_since("2019")', asOf("2026-12-14"))).toBe("EVL-03");
    expect(code('years_since("2019-12")', asOf("2026-12"))).toBe("EVL-03");
  });
});

describe("undefined names (S14)", () => {
  const env: Env = { obj: { x: Rational.ONE } };

  it("errors on undefined names and functions", () => {
    expect(code("zz + 1")).toBe("EVL-02");
    expect(code("foo(1)")).toBe("EVL-02");
    expect(code("obj.z", env)).toBe("EVL-02");
    expect(code("obj.x.y", env)).toBe("EVL-02");
    expect(code("constructor")).toBe("EVL-02");
  });

  it("resolves dotted names", () => {
    expect(shown("obj.x + 1", env)).toBe("2");
  });
});

describe("result conversion (S15)", () => {
  const out = (src: string) => attempt(() => toJson(evalExpr(src, {}, []), []));

  it("writes integers and finite decimals", () => {
    expect(out("8/4")).toBe(2n);
    expect(out("-7")).toBe(-7n);
    const quarter = out("1/4");
    expect(quarter).toEqual(n("1/4"));
    expect(decimalString(quarter as Rational)).toBe("0.25");
    expect(out("true")).toBe(true);
    expect(out('"x"')).toBe("x");
  });

  it("keeps decimals that a double cannot hold", () => {
    // The value of a to_json fixture, the case conformance/divergences.yaml lists.
    const value = (id: string) =>
      n((JSON.parse(readFileSync(`conformance/fixtures/${id}.json`, "utf8")) as { input: { value: { $frac: string } } }).input.value.$frac);
    // 1000000000000000000876/25 and 200000000000000000005/2
    const a = toJson(value("to_json/random-0050"), []);
    const b = toJson(value("to_json/random-0082"), []);
    expect(decimalString(a as Rational)).toBe("40000000000000000035.04");
    expect(decimalString(b as Rational)).toBe("100000000000000000002.5");
  });

  it("rejects other fractions and non-values", () => {
    expect(out("1/3")).toEqual({ code: "EVL-03", path: [] });
    expect(out("2/7")).toEqual({ code: "EVL-03", path: [] });
    expect(attempt(() => toJson(null, ["a"]))).toEqual({ code: "EVL-03", path: ["a"] });
  });
});

describe("argument counts (S87)", () => {
  it.each(["abs(1, 2)", "if(true, 1)", "min()", "max()", "floor()", "round_half_up(1, 2)", "years_since()"])(
    "%s",
    (src) => expect(code(src, { as_of: "2026-12-14" })).toBe("EVL-01"),
  );
});

describe("error paths", () => {
  it("carry the caller's path", () => {
    expect(attempt(() => evalExpr("1/0", {}, ["spaces", 2, "area"]))).toEqual({
      code: "EVL-03",
      path: ["spaces", 2, "area"],
    });
  });
});

describe("expr fixtures", () => {
  const dir = "conformance/fixtures/expr";
  const diverged = new Set(parseDivergences(readFileSync("conformance/divergences.yaml", "utf8")).map((d) => d.case));
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

  it("exist", () => expect(files.length).toBeGreaterThan(0));

  it.each(files)("%s", (file) => {
    const id = `expr/${file}`;
    const fixture = parseFixture(id, readFileSync(join(dir, file), "utf8"));
    const verdict = compareResult(fixture, exprAdapter(fixture.input));
    if (diverged.has(id)) expect(verdict.match).toBe(false);
    else expect(verdict.match ? "match" : verdict.reason).toBe("match");
  });
});
