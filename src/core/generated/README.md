# Generated definition data

The files in this directory are generated from the spec bundle in `spec/`. Do not edit them by hand. This README is the only hand-written file here.

Regenerate them with:

```sh
.venv/bin/python3 conformance/export_model.py
```

The script needs PyYAML (`python3 -m venv .venv && .venv/bin/pip install pyyaml==6.0.5`). Running it again on an unchanged `spec/` must leave `git status --porcelain -- src/core/generated` empty.

| File | Source | Contents |
| --- | --- | --- |
| `model.json` | `spec/definitions/model.py` | `text_fields`: field names read as free text, never as expressions (`model.text_fields()`). `REF_FIELDS`: field names holding ids, rewritten when a component is included (`model.REF_FIELDS`, sorted). `vocab`: the vocabularies, including `space_group`, the category of each space kind (`model.vocab`; the script checks it equals `spec/vocab.ja.json`). |
| `schemas.json` | `spec/schemas/*.schema.json` | The seven normative JSON Schemas, keyed by `$id`. `spec/schemas/source/` is not included. |
| `rules.json` | `spec/definitions/rules.yaml` | All rule codes, in file order, each with `code`, `stage`, `severity`, and `text`. |
| `rule-codes.ts` | `spec/definitions/rules.yaml` | One `as const` array of codes per stage, in file order (`EVALUATE_CODES`, `SCHEMA_CODES`, `VALIDATE_CODES`, `CHANGE_CODES`, `DERIVE_CODES`), the union type of each (`EvaluateCode` and so on), `RuleCode`, their union, so the type check rejects a code that does not exist, and `SEVERITIES`, the severity of each code. The script stops, writing nothing, on an unknown stage, a stage with no code, a code listed twice, or a severity other than `error`, `warning`, `info`. |
| `ruleset-jp-fair-display.json` | `spec/rulesets/jp-fair-display.yaml` | The default ruleset used by `build` when no ruleset is passed. |
