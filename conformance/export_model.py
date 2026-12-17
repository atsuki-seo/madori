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


def write_json(name, data):
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    (OUT / name).write_text(text, encoding="utf-8", newline="\n")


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


def rules():
    entries = read_yaml(SPEC / "definitions" / "rules.yaml")
    fields = ["code", "stage", "severity", "text"]
    for r in entries:
        if sorted(r) != sorted(fields):
            sys.exit(f"rules.yaml: unexpected fields in {r}")
    return [{k: r[k] for k in fields} for r in entries]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    write_json("model.json", model_data())
    write_json("schemas.json", schemas())
    write_json("rules.json", rules())
    write_json("ruleset-jp-fair-display.json", read_yaml(SPEC / "rulesets" / "jp-fair-display.yaml"))


if __name__ == "__main__":
    main()
