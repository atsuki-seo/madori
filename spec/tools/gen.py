#!/usr/bin/env python3
"""定義元(definitions/)から、規格書・JSON Schema・語彙を生成する。

  python3 tools/gen.py

出力:
  SPEC.md                         規格書(definitions/spec.md の本文に、生成した表を差し込む)
  schemas/*.schema.json           展開結果の JSON Schema(規範)
  schemas/source/*.schema.json    記述の JSON Schema(エディタの補完用。規範ではない)
  vocab.ja.json                   語彙
"""
import copy
import json
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "definitions"))
import model  # noqa: E402

BASE = model.BASE

missing = model.fill_descriptions()
bad = model.check_consistency()
if missing or bad:
    sys.exit(f"定義の不足: 説明の無い項目 {missing} / 型の食い違う項目名 {bad}")


def dump(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


TITLES = {"core": "共通の型・平面の位相・開口・器具・高さ・来歴", "building": "建物・建物の階・間取りタイプ・住戸・屋根",
          "equipment": "設備・取付方法・電気回路", "site": "敷地", "listing": "取引条件", "layout": "家具配置(提案)"}

# ------------------------------------------------------------------ 展開結果のスキーマ(規範)
for m, defs in model.MOD.items():
    dump(ROOT / "schemas" / f"{m}.schema.json",
         {"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": f"{BASE}{m}.schema.json",
          "title": f"madori 1.0 / {m} — {TITLES[m]}", "$defs": defs})
dump(ROOT / "schemas" / "madori.schema.json",
     {"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": f"{BASE}madori.schema.json",
      "title": "madori 1.0 — 展開結果", **model.ROOT})

# ------------------------------------------------------------------ 記述のスキーマ(補完用)
EXPR = {"type": "string", "pattern": "^=", "description": "式"}
TMPL = {"type": "string", "pattern": "[{]", "description": "テンプレート"}
CASES = {"type": "object", "required": ["cases"], "properties": {"cases": {"type": "array"}}}
GEN = {"repeat": {"description": "繰り返し: {変数: \"a..b\"} または その配列"},
       "when": {"description": "条件(式)。偽ならこの要素を作らない"}}


def to_source(s):
    if isinstance(s, list):
        return [to_source(x) for x in s]
    if not isinstance(s, dict):
        return s
    s = {k: to_source(v) for k, v in s.items()}
    if "propertyNames" in s and "pattern" in s["propertyNames"]:
        s["propertyNames"] = {"pattern": "^[a-z{][a-z0-9_{}:]*$"}
    t = s.get("type")
    if t in ("integer", "number", "boolean"):
        return {"anyOf": [s, EXPR, CASES]}
    if t == "string" and ("enum" in s or "pattern" in s):
        return {"anyOf": [s, EXPR, TMPL, CASES]}
    if "enum" in s and "type" not in s:
        return {"anyOf": [s, EXPR, CASES]}
    if t == "object" and "properties" in s and s.get("additionalProperties") is False:
        s["properties"] = {**s["properties"], **GEN}
    return s


src = {m: to_source(copy.deepcopy(d)) for m, d in model.MOD.items()}
src["core"]["level"]["properties"]["include"] = {
    "type": "array", "description": "部品の取り込み",
    "items": {"type": "object", "required": ["component", "as"],
              "properties": {"component": {"type": "string"}, "as": {"type": "string"}, "at": {},
                             "rotation_deg": {}, "mirror": {}, "params": {"type": "object"}, **GEN}}}
src["core"]["level"]["properties"]["nodes"] = {"anyOf": [src["core"]["nodes"], {"type": "array"}]}
for m, defs in src.items():
    dump(ROOT / "schemas" / "source" / f"{m}.schema.json",
         {"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": f"{BASE}source/{m}.schema.json",
          "title": f"madori 1.0 記述(補完用) / {m}", "$defs": defs})
root_src = to_source(copy.deepcopy(model.ROOT))
root_src["properties"].update({
    "params": {"type": "object", "description": "パラメータ"},
    "components": {"type": "object", "description": "部品"},
    "imports": {"type": "object", "description": "外部ライブラリ"},
    "rules": {"type": "array", "description": "規則(導出した値による追加)"},
})
dump(ROOT / "schemas" / "source" / "madori.schema.json",
     {"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": f"{BASE}source/madori.schema.json",
      "title": "madori 1.0 — 記述(エディタの補完用。規範ではない)", **root_src})

# ------------------------------------------------------------------ 語彙
dump(ROOT / "vocab.ja.json", model.vocab)

# ------------------------------------------------------------------ 規格書
RULES = yaml.safe_load((ROOT / "definitions" / "rules.yaml").read_text(encoding="utf-8"))
SEV = {"error": "不適合", "warning": "警告", "info": "参考"}
STAGE = {"evaluate": "評価", "schema": "書式", "validate": "検証", "change": "変更", "derive": "導出"}


def type_label(ps, defs_all):
    if "$ref" in ps:
        name = ps["$ref"].split("/")[-1]
        return {"id": "id", "point": "座標 [x, y]", "yen": "円(整数)", "year_month": "年月", "date": "日付",
                "status": "状態(列挙)", "ext": "拡張", "nodes": "ノードの表", "id_list": "idの配列",
                "heights": "高さの表", "fudosan_id": "不動産ID"}.get(name, f"→ {name}")
    if "x-labels-ja" in ps:
        vals = list(ps["x-labels-ja"])
        return "列挙: " + ("・".join(f"`{v}`" for v in vals) if len(vals) <= 8 else f"{len(vals)}種（付録A）")
    if "const" in ps:
        return f"定数 `{ps['const']}`"
    if "enum" in ps:
        return "列挙: " + "・".join(f"`{v}`" for v in ps["enum"][:8]) + ("…" if len(ps["enum"]) > 8 else "")
    if "oneOf" in ps:
        return "次のどれか: " + " / ".join(type_label(x, defs_all) for x in ps["oneOf"])
    t = ps.get("type")
    if model.is_text(ps):
        return "文字列（自由記述）" if t == "string" else "文字列（自由記述）の配列"
    if t == "integer":
        lo = ps.get("minimum")
        return "整数" + (f"（{lo} 以上）" if lo is not None else "")
    if t == "number":
        return "数"
    if t == "boolean":
        return "真偽"
    if t == "string":
        return "文字列（形式: `" + ps["pattern"] + "`）" if "pattern" in ps else "文字列(id または exterior)"
    if t == "array":
        return "配列（" + type_label(ps.get("items", {}), defs_all) + "）"
    if t == "object":
        return "オブジェクト" if "properties" in ps else "表（キー → 値）"
    return "（任意）"


def entity_table(name, sch, defs_all, depth=0):
    rows = []
    req = set(sch.get("required", []))
    for p, ps in sch.get("properties", {}).items():
        cell = lambda x: str(x).replace("|", "\\|")
        rows.append(f"| `{p}` | {cell(type_label(ps, defs_all))} | {'必須' if p in req else '任意'} | {cell(ps.get('description', ''))} |")
    out = [f"| 項目 | 型 | 必須 | 意味 |", "|---|---|---|---|", *rows]
    nested = []
    for p, ps in sch.get("properties", {}).items():
        if ps.get("type") == "object" and "properties" in ps and ps["properties"]:
            nested.append((f"{name}.{p}", ps))
        if ps.get("type") == "array" and isinstance(ps.get("items"), dict) and "properties" in ps["items"]:
            nested.append((f"{name}.{p}[]", ps["items"]))
    return out, nested


ORDER = [("core", ["edge", "space", "ceiling", "opening", "fixture", "level", "provenance"]),
         ("equipment", ["equipment", "mount_wall", "mount_ceiling", "mount_floor", "mount_space", "mount_unit"]),
         ("building", ["building", "building_floor", "roof", "unit_type", "unit", "placement"]),
         ("layout", ["layout", "layout_item"]), ("site", ["site"]),
         ("listing", ["listing", "amount", "availability"])]


def entity_tables():
    defs_all = {n: s for d in model.MOD.values() for n, s in d.items()}
    out = []
    done = set()
    for m, names in ORDER:
        for n in names:
            done.add(n)
            s = defs_all[n]
            out.append(f"#### `{n}`  — {s.get('description', '')}\n")
            if "oneOf" in s:
                for i, br in enumerate(s["oneOf"], 1):
                    out.append(f"形式{i}: {br.get('description', '')}\n")
                    t, _ = entity_table(n, br, defs_all)
                    out += t + [""]
                continue
            t, nested = entity_table(n, s, defs_all)
            out += t + [""]
            while nested:
                nn, ns = nested.pop(0)
                out.append(f"`{nn}`\n")
                t, more = entity_table(nn, ns, defs_all)
                out += t + [""]
                nested += more
    rest = [n for n in defs_all if n not in done and n not in
            ("id", "point", "nodes", "id_list", "year_month", "date", "yen", "status", "ext", "fudosan_id", "heights")]
    assert not rest, f"規格書の表に載っていない定義: {rest}"
    # 種類ごとの仕様(spec)
    out.append("#### 種類ごとの仕様（`spec`）\n")
    out.append("| 対象 | 種類 | 仕様の項目 |\n|---|---|---|")
    for owner, defname, key in (("空間", "space", "kind"), ("器具", "fixture", "kind"), ("設備", "equipment", "type")):
        for br in defs_all[defname].get("allOf", []):
            cond = br.get("if", {}).get("properties", {}).get(key, {})
            spec = br.get("then", {}).get("properties", {}).get("spec")
            if "const" in cond and spec and spec.get("properties"):
                req = set(spec.get("required", []))
                items = "、".join(f"`{p}`{'（必須）' if p in req else ''}: {ps.get('description', '')}"
                                 for p, ps in spec["properties"].items())
                out.append(f"| {owner} | `{cond['const']}` | {items} |")
    out.append("\n#### 設備の種類ごとの取付方法\n")
    out.append("| 種類 | 名前 | 分類 | 取付方法 |\n|---|---|---|---|")
    for k, v in model.EQUIPMENT.items():
        mounts = v[2] + (["space"] if "space" not in v[2] and "unit" not in v[2] else [])
        out.append(f"| `{k}` | {v[0]} | {model.CATEGORIES[v[1]]} | {'・'.join(mounts)} |")
    return "\n".join(out)


def rule_table():
    rows = ["| コード | 段階 | 重さ | 規則 |", "|---|---|---|---|"]
    rows += [f"| {r['code']} | {STAGE[r['stage']]} | {SEV[r['severity']]} | {r['text']} |" for r in RULES]
    return "\n".join(rows)


def vocab_tables():
    out = []
    for name, d in model.vocab.items():
        if name in ("equipment", "space_group"):
            continue
        out.append(f"#### `{name}`\n\n| コード | 日本語名 |\n|---|---|")
        out += [f"| `{k}` | {v} |" for k, v in d.items()]
        out.append("")
    out.append("#### `space_kind` の分類\n\n| 分類 | 種類 |\n|---|---|")
    groups = {}
    for k, g in model.vocab["space_group"].items():
        groups.setdefault(g, []).append(f"`{k}`")
    out += [f"| `{g}` | {'・'.join(v)} |" for g, v in groups.items()]
    return "\n".join(out)


tpl = (ROOT / "definitions" / "spec.md").read_text(encoding="utf-8")
fills = {
    "ENTITY_TABLES": entity_tables(),
    "RULE_TABLE": rule_table(),
    "VOCAB_TABLES": vocab_tables(),
    "TEXT_FIELDS": "・".join(f"`{x}`" for x in model.text_fields()),
    "REF_FIELDS": "・".join(f"`{x}`" for x in sorted(model.REF_FIELDS)),
    "RULE_COUNT": str(len(RULES)),
    "EQUIPMENT_COUNT": str(len(model.EQUIPMENT)),
    "SPACE_COUNT": str(len(model.SPACE_KINDS)),
}
unknown = set(re.findall(r"\{\{([A-Z_]+)\}\}", tpl)) - set(fills)
if unknown:
    sys.exit(f"規格書の本文に未定義の差し込み: {unknown}")
for k, v in fills.items():
    tpl = tpl.replace("{{" + k + "}}", v)
(ROOT / "SPEC.md").write_text(tpl, encoding="utf-8")
print(f"生成: SPEC.md, schemas/ ({len(model.MOD)}+1), schemas/source/, vocab.ja.json / 規則 {len(RULES)} 件")
