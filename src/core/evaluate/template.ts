import { evalExpr } from "../expr/eval.ts";
import { type Env, EvalError, type Path, show } from "../expr/value.ts";
import { Rational } from "../num/rational.ts";

const FORMAT = /^0?[0-9]+$/;

// SPEC 5.4 only names `0?[0-9]+`; the reference formats with Python's format(int, spec), so a width
// pads with spaces and a leading 0 pads with zeros after the sign (S86).
function formatInt(n: bigint, format: string | undefined): string {
  const digits = n.toString();
  if (format === undefined) return digits;
  const zero = format.startsWith("0");
  const width = Number(zero ? format.slice(1) || "0" : format);
  if (!zero) return digits.padStart(width, " ");
  const sign = n < 0n ? "-" : "";
  return sign + digits.slice(sign.length).padStart(width - sign.length, "0");
}

export function render(template: string, env: Env, path: Path): string {
  if (!template.includes("{") && !template.includes("}")) return template;
  let out = "";
  let i = 0;
  while (i < template.length) {
    if (template.startsWith("{{", i)) {
      out += "{";
      i += 2;
    } else if (template.startsWith("}}", i)) {
      out += "}";
      i += 2;
    } else if (template[i] === "{") {
      const j = template.indexOf("}", i);
      if (j < 0) throw new EvalError("EVL-07", path, `template "${template}" has an unclosed brace`);
      let inner = template.slice(i + 1, j);
      let format: string | undefined;
      // The reference splits at the last colon, even one inside a string literal (plan section 8).
      const colon = inner.lastIndexOf(":");
      if (colon >= 0) {
        format = inner.slice(colon + 1);
        inner = inner.slice(0, colon);
        if (!FORMAT.test(format)) {
          throw new EvalError("EVL-07", path, `template "${template}": format "${format}" is not allowed (e.g. 02)`);
        }
      }
      const v = evalExpr(inner, env, path);
      if (v instanceof Rational) {
        if (!v.isInteger()) throw new EvalError("EVL-03", path, `number ${v} in a template is not an integer`);
        out += formatInt(v.num, format);
      } else if (typeof v === "string" && format === undefined) {
        out += v;
      } else {
        throw new EvalError("EVL-03", path, `a template takes an integer or a string, got ${show(v)}`);
      }
      i = j + 1;
    } else if (template[i] === "}") {
      throw new EvalError("EVL-07", path, `template "${template}" has an unmatched }`);
    } else {
      out += template[i];
      i++;
    }
  }
  return out;
}
