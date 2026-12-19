#!/usr/bin/env python3
import json
import sys
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parent.parent
SPEC = REPO / "spec"
OUT = REPO / "src" / "core" / "generated"

# spec/ must stay byte-identical, so importing model.py must not leave a __pycache__ in it.
sys.dont_write_bytecode = True
sys.path.insert(0, str(SPEC / "definitions"))
import model  # noqa: E402


def json_text(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def read_yaml(path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def model_data():
    vocab_file = read_json(SPEC / "vocab.ja.json")
    if vocab_file != model.vocab:
        sys.exit("spec/vocab.ja.json differs from model.vocab")
    return {
        "text_fields": model.text_fields(),
        "REF_FIELDS": sorted(model.REF_FIELDS),
        "vocab": model.vocab,
    }


def schemas():
    docs = [read_json(p) for p in (SPEC / "schemas").glob("*.schema.json")]
    return {d["$id"]: d for d in sorted(docs, key=lambda d: d["$id"])}


SEVERITIES = ("error", "warning", "info")


def rules():
    entries = read_yaml(SPEC / "definitions" / "rules.yaml")
    fields = ["code", "stage", "severity", "text"]
    seen = set()
    for r in entries:
        if sorted(r) != sorted(fields):
            sys.exit(f"rules.yaml: unexpected fields in {r}")
        if r["code"] in seen:
            sys.exit(f"rules.yaml: code {r['code']} is listed twice")
        seen.add(r["code"])
        if r["severity"] not in SEVERITIES:
            sys.exit(f"rules.yaml: unknown severity {r['severity']} of {r['code']}")
    return [{k: r[k] for k in fields} for r in entries]


# rules.yaml names its stages only in a comment, so the export lists them and stops on any other.
STAGES = ("evaluate", "schema", "validate", "change", "derive")


# TypeScript cannot narrow the strings of a JSON import to literals, so the codes are also written as TypeScript.
def rule_codes_ts(entries):
    unknown = sorted({r["stage"] for r in entries} - set(STAGES))
    if unknown:
        sys.exit(f"rules.yaml: unknown stage {', '.join(unknown)}")
    lines = ["// Generated from spec/definitions/rules.yaml by conformance/export_model.py. Do not edit by hand.", ""]
    for s in STAGES:
        codes = [r["code"] for r in entries if r["stage"] == s]
        if not codes:
            sys.exit(f"rules.yaml: no code of stage {s}")
        lines += [f"export const {s.upper()}_CODES = [", *(f"  {json.dumps(c)}," for c in codes), "] as const;", ""]
    lines += [f"export type {s.capitalize()}Code = (typeof {s.upper()}_CODES)[number];" for s in STAGES]
    lines.append(f"export type RuleCode = {' | '.join(f'{s.capitalize()}Code' for s in STAGES)};")
    severities = (f"  {json.dumps(r['code'])}: {json.dumps(r['severity'])}," for r in entries)
    lines += ["", "export const SEVERITIES = {", *severities, "} as const;"]
    return "\n".join(lines) + "\n"


def main():
    # Every output is built before any is written, so a stop leaves the directory as it was.
    entries = rules()
    outputs = {
        "model.json": json_text(model_data()),
        "schemas.json": json_text(schemas()),
        "rules.json": json_text(entries),
        "rule-codes.ts": rule_codes_ts(entries),
        "ruleset-jp-fair-display.json": json_text(read_yaml(SPEC / "rulesets" / "jp-fair-display.yaml")),
    }
    OUT.mkdir(parents=True, exist_ok=True)
    for name, text in outputs.items():
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
