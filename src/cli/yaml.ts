import { Document, isScalar, type ScalarTag, visit } from "yaml";
import { decimalString, parseDecimal } from "../core/num/decimal.ts";
import { Rational } from "../core/num/rational.ts";

// Every number the core produces is an integer or a finite decimal (a Rational with a 2^a 5^b
// denominator, or a double). Writing the exact decimal keeps the output free of exponents and of
// platform float formatting, so it reads back as the same value and the bytes are reproducible (S45).
function decimal(v: unknown): string {
  const r = v instanceof Rational ? v : parseDecimal(String(v));
  const text = r === undefined ? undefined : decimalString(r);
  if (text === undefined) throw new Error(`${String(v)} is not a finite decimal`);
  return text;
}

// `yaml` prefers, among the tags that identify a value, those with a `test`, so this tag needs one to
// win over the core schema's number tags, which would write 1e-7 and 1e+21.
const decimalTag: ScalarTag = {
  tag: "tag:yaml.org,2002:float",
  default: true,
  identify: (v) => v instanceof Rational || typeof v === "number",
  test: /^-?[0-9]+(\.[0-9]+)?$/,
  resolve: (text) => parseDecimal(text),
  stringify: ({ value }) => decimal(value),
};

const isNumber = (v: unknown) => typeof v === "bigint" || typeof v === "number" || v instanceof Rational;

// Short sequences of scalars go on one line, as the reference implementation writes them
// (`evaluate.py` `dump_yaml`, `build.py` `main`).
export type Flow = "numbers-up-to-4" | "scalars-up-to-12";

export function dumpYaml(data: unknown, flow: Flow): string {
  const doc = new Document(data, {
    version: "1.2",
    // Quote strings such as `yes` or `2025-04-01` that a YAML 1.1 reader would take for another type.
    compat: "yaml-1.1",
    customTags: (tags) => [decimalTag, ...tags],
    aliasDuplicateObjects: false,
  });
  visit(doc, {
    Seq(_, seq) {
      const short = flow === "numbers-up-to-4" ? seq.items.length <= 4 : seq.items.length <= 12;
      const plain = seq.items.every((item) =>
        flow === "numbers-up-to-4" ? isScalar(item) && isNumber(item.value) : isScalar(item),
      );
      if (short && plain) seq.flow = true;
    },
  });
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}
