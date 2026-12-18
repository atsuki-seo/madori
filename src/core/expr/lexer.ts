import { parseDecimal } from "../num/decimal.ts";
import type { Rational } from "../num/rational.ts";
import { EvalError, type Path } from "./value.ts";

export type Token =
  | { t: "num"; v: Rational }
  | { t: "str"; v: string }
  | { t: "op"; v: string }
  | { t: "kw"; v: string }
  | { t: "name"; v: string }
  | { t: "end" };

// SPEC 5.3 does not define whitespace; this is the set the reference accepts (Python's str.isspace).
const WS = String.raw`[\t\n\v\f\r\x1c-\x1f \x85\xa0  -     　]`;
const TOKEN = new RegExp(
  String.raw`${WS}*(?:([0-9]+(?:\.[0-9]+)?)|("(?:[^"\\]|\\[^\n])*")|(\/\/|==|!=|<=|>=|[-+*/%<>(),.])|([A-Za-z_][A-Za-z0-9_]*))`,
  "y",
);
const BLANK = new RegExp(`^${WS}*$`);
const KEYWORDS = new Set(["and", "or", "not", "true", "false"]);

export function tokenize(src: string, path: Path): Token[] {
  const out: Token[] = [];
  let pos = 0;
  while (pos < src.length && !BLANK.test(src.slice(pos))) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(src);
    if (!m) throw new EvalError("EVL-01", path, `expression "${src}": cannot read character ${pos + 1}`);
    const [, num, str, op, name] = m;
    if (num !== undefined) out.push({ t: "num", v: parseDecimal(num)! });
    else if (str !== undefined) out.push({ t: "str", v: str.slice(1, -1).split('\\"').join('"') });
    else if (op !== undefined) out.push({ t: "op", v: op });
    else if (KEYWORDS.has(name!)) out.push({ t: "kw", v: name! });
    else out.push({ t: "name", v: name! });
    pos = TOKEN.lastIndex;
  }
  out.push({ t: "end" });
  return out;
}
