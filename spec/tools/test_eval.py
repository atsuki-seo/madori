#!/usr/bin/env python3
"""記述言語(評価器)の確認。式の厳密さ・型・分岐・繰り返し・テンプレート・部品・外部ライブラリ・規則・変更文書・恒等性。
最後に、rules.yaml の全コードが test_rules / test_eval のどこかで確かめられているかを数える。"""
import copy
import hashlib
import re
import sys
import tempfile
from pathlib import Path

import yaml

TOOLS = Path(__file__).resolve().parent
SPEC = TOOLS.parent
sys.path.insert(0, str(TOOLS))
import evaluate as E  # noqa: E402

ok = fail = 0
TESTED: set[str] = set()


def check(title, cond, detail=""):
    global ok, fail
    if cond:
        ok += 1
    else:
        fail += 1
        print(f"  ✗ {title} {detail}")


def expr(src, env=None):
    return E.eval_expr(src, {k: E.to_env(v) for k, v in (env or {}).items()}, [])


def err_code(fn):
    try:
        fn()
    except E.EvalError as e:
        return e.code
    return None


def expect_err(code, title, fn):
    TESTED.add(code)
    got = err_code(fn)
    check(f"{code} {title}", got == code, f"(実際: {got})")


TMP = Path(tempfile.mkdtemp())


def run_src(doc, files=None, overrides=None):
    for name, content in (files or {}).items():
        (TMP / name).parent.mkdir(parents=True, exist_ok=True)
        (TMP / name).write_text(content, encoding="utf-8")
    p = TMP / "src.yaml"
    p.write_text(yaml.safe_dump(doc, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return E.Evaluator(p, overrides).run()


MIN = yaml.safe_load((SPEC / "examples/minimal_1k.yaml").read_text(encoding="utf-8"))


def mini(**top):
    d = copy.deepcopy(MIN)
    d.update(top)
    return d


def lv(d):
    return d["buildings"][0]["unit_types"][0]["levels"][0]


# ------------------------------------------------------------------ 式
check("有理数で厳密に計算する", expr("1/3 + 1/3 + 1/3") == 1)
check("0.1 + 0.2 == 0.3", expr("0.1 + 0.2 == 0.3") is True)
check("優先順位", expr("2 + 3 * 4") == 14 and expr("(2 + 3) * 4") == 20)
check("// と % は床方向", expr("-7 // 2") == -4 and expr("-7 % 2") == 1)
check("round_half_up は 0.5 を上へ", expr("round_half_up(2.5)") == 3 and expr("round_half_up(-2.5)") == -2)
check("if は選ばれた方だけ評価", expr("if(true, 1, 1/0)") == 1)
check("and は短絡する", expr("false and 1/0 == 1") is False)
check("文字列の比較", expr('k == "ih"', {"k": "ih"}) is True)
check("名前の参照", expr("4*m", {"m": 910}) == 3640)
check("years_since は基準日で決まる", expr('years_since("2019-03")', {"as_of": "2026-12-14"}) == 7)
check("years_since 誕生日前", expr('years_since("2019-12-15")', {"as_of": "2026-12-14"}) == 6)
check("整数になる結果は整数", E.to_json(expr("7280/2"), []) == 3640 and isinstance(E.to_json(expr("7280/2"), []), int))
check("有限小数は小数", E.to_json(expr("1/4"), []) == 0.25)
expect_err("EVL-01", "構文の誤り", lambda: expr("1 +"))
expect_err("EVL-01", "比較の連結", lambda: expr("1 < 2 < 3"))
expect_err("EVL-02", "未定義の名前", lambda: expr("x + 1"))
expect_err("EVL-02", "未定義の関数", lambda: expr("sqrt(2)"))
expect_err("EVL-03", "数と真偽値の足し算", lambda: expr("1 + true"))
expect_err("EVL-03", "if の条件が数", lambda: expr("if(1, 2, 3)"))
expect_err("EVL-03", "0 で割る", lambda: expr("1/0"))
expect_err("EVL-03", "有限小数にならない結果", lambda: E.to_json(expr("1/3"), []))
expect_err("EVL-03", "型の違う比較", lambda: expr('1 == "1"'))
expect_err("EVL-11", "as_of なしの years_since", lambda: expr('years_since("2019-03")'))
expect_err("EVL-15", "不明(null)の値で計算", lambda: expr("x + 1", {"x": None}))

# ------------------------------------------------------------------ テンプレート
env = {"f": E.Fraction(5), "n": E.Fraction(3), "s": "A"}
check("テンプレートの書式", E.render("u{f}{n:02}", env, []) == "u503")
check("波括弧のエスケープ", E.render("{{x}} {s}", env, []) == "{x} A")
expect_err("EVL-07", "閉じていない波括弧", lambda: E.render("u{f", env, []))
expect_err("EVL-07", "使えない書式", lambda: E.render("{f:x}", env, []))
expect_err("EVL-03", "整数でない数をテンプレートへ", lambda: E.render("{f/2}", env, []))

# ------------------------------------------------------------------ 文書の評価
d = mini(params={"t": 150})
lv(d)["edges"][0]["wall"]["thickness_mm"] = "=t"
r = run_src(d)
check("パラメータの式が値になる", lv(r)["edges"][0]["wall"]["thickness_mm"] == 150)
check("テキスト項目の = は式にならない", run_src(mini(listing={**MIN["listing"], "title": "=1+1"}))["listing"]["title"] == "=1+1")
r = run_src(mini(params={"t": 150}, listing={**MIN["listing"], "title": "壁{t}"}))
check("テキスト項目もテンプレートは使える", r["listing"]["title"] == "壁150")

d = mini(params={"a": "=b+1", "b": "=a+1"})
expect_err("EVL-04", "パラメータの循環", lambda: run_src(d))
d = mini(params={"k": {"choices": ["ih", "gas"], "value": "oil"}})
expect_err("EVL-14", "選択肢にない値", lambda: run_src(d))
expect_err("EVL-14", "上書きで選択肢外", lambda: run_src(mini(params={"k": {"choices": ["ih", "gas"], "value": "ih"}}), overrides={"k": "oil"}))
expect_err("EVL-02", "記述にないパラメータの上書き", lambda: run_src(mini(params={}), overrides={"z": 1}))
expect_err("EVL-12", "予約語のパラメータ名", lambda: run_src(mini(params={"unit": 1})))
expect_err("EVL-12", "未知の最上位キー", lambda: run_src(mini(macros={})))

# 繰り返し・when・順序
d = mini(params={"k": 3})
eq = lv(d).setdefault("equipment", [])
base_out = next(q for q in lv(MIN).get("equipment", []) if q["type"] == "outlet")
eq.append({**copy.deepcopy(base_out), "id": "rep_{i}_{j}", "repeat": [{"i": "1..2"}, {"j": "=[1]" if False else "1..k"}],
           "when": "=i + j != 4"})
r = run_src(d)
ids = [q["id"] for q in lv(r)["equipment"] if q["id"].startswith("rep_")]
check("繰り返しの順序(外側が先)と when", ids == ["rep_1_1", "rep_1_2", "rep_2_1", "rep_2_3"], str(ids))
d2 = copy.deepcopy(d)
lv(d2)["equipment"][-1]["repeat"] = {"i": "1..200000"}
expect_err("EVL-06", "上限を超える繰り返し", lambda: run_src(d2))
d2 = copy.deepcopy(d)
lv(d2)["equipment"][-1]["repeat"] = {"i": "1..x"}
expect_err("EVL-02", "範囲に未定義の名前", lambda: run_src(d2))
d2 = copy.deepcopy(d)
lv(d2)["equipment"][-1]["repeat"] = {"i": "1-3"}
expect_err("EVL-06", "範囲の書き方", lambda: run_src(d2))
d2 = copy.deepcopy(d)
lv(d2)["edges"][0]["when"] = "=true"
lv(d2)["edges"][0] = {**lv(d2)["edges"][0]}
d2["buildings"][0]["when"] = None
d2["buildings"][0].pop("when")
d2["buildings"][0]["name"] = {"repeat": {"i": "1..2"}}
expect_err("EVL-12", "repeat をリスト以外に書く", lambda: run_src(d2))

# cases
d = mini(params={"k": "gas"})
lv(d)["edges"][0]["wall"]["thickness_mm"] = {"cases": [{"when": '=k == "ih"', "then": 100}, {"when": '=k == "gas"', "then": 120},
                                                       {"else": 150}]}
check("cases は最初に当てはまったもの", lv(run_src(d))["edges"][0]["wall"]["thickness_mm"] == 120)
lv(d)["edges"][0]["wall"]["thickness_mm"] = {"cases": [{"when": "=false", "then": 100}]}
expect_err("EVL-05", "else のない cases", lambda: run_src(d))

# 部品
COMP = {"box": {"params": {"s": {"default": 1000}},
                "nodes": {"p": [0, 0], "q": ["=s", 0]},
                "edges": [{"id": "e", "from": "p", "to": "q", "kind": "wall", "wall": {"thickness_mm": 100}, "arc": {"sagitta_mm": 100}}],
                "fixtures": [{"id": "fx", "kind": "toilet", "space": "room", "center": [100, 200],
                              "size": {"width_mm": 400, "depth_mm": 650}, "front_deg": 30}]}}
frag = E.Evaluator.rename(copy.deepcopy({"nodes": {"p": [0, 0], "q": [1000, 0]}, "edges": COMP["box"]["edges"],
                                         "fixtures": COMP["box"]["fixtures"]}), "b1_")
check("部品の id に接頭辞が付く", set(frag["nodes"]) == {"b1_p", "b1_q"} and frag["edges"][0]["id"] == "b1_e"
      and frag["edges"][0]["from"] == "b1_p")
check("部品外の参照(room)はそのまま", frag["fixtures"][0]["space"] == "room")
t = E.Evaluator.transform(copy.deepcopy(frag), [5000, 0], 90, True)
check("反転→回転→移動の順", t["nodes"]["b1_q"] == [5000, -1000], str(t["nodes"]))
check("反転で弧の向きが逆", t["edges"][0]["arc"]["sagitta_mm"] == -100)
check("反転と回転で正面の向き", t["fixtures"][0]["front_deg"] == (180 - 30 + 90) % 360)

d = mini(components={"loop": {"include": [{"component": "loop", "as": "x"}]}})
lv(d)["include"] = [{"component": "loop", "as": "a"}]
expect_err("EVL-08", "部品の循環", lambda: run_src(d))
d = mini()
lv(d)["include"] = [{"component": "nothing", "as": "a"}]
expect_err("EVL-08", "ない部品", lambda: run_src(d))
d = mini(components={"c": {"params": {"s": {}}, "nodes": {"zz": [0, 0]}}})
lv(d)["include"] = [{"component": "c", "as": "a"}]
expect_err("EVL-08", "必須パラメータの指定漏れ", lambda: run_src(d))
d = mini(components={"c": {"nodes": {"a": [0, 0]}}})
first = next(iter(lv(d)["nodes"]))
lv(d)["nodes"][f"x_{first}"] = [99999, 99999]
lv(d)["include"] = [{"component": "c", "as": "x"}]
d["components"]["c"]["nodes"] = {first: [0, 0]}
expect_err("EVL-17", "取り込んだノード id の重複", lambda: run_src(d))
d = mini()
lv(d)["nodes"] = [{"id": "a", "at": [0, 0]}, {"id": "a", "at": [1, 1]}]
expect_err("EVL-17", "配列で書いたノードの重複", lambda: run_src(d))
d = mini()
lv(d)["edges"][0]["include"] = []
expect_err("EVL-12", "include はレベルと部品の本体だけ", lambda: run_src(d))

# 外部ライブラリ
LIB = "madori_library: \"1.0\"\ncomponents:\n  c:\n    nodes: {zz: [0, 0]}\n"
h = hashlib.sha256(LIB.encode()).hexdigest()
d = mini(imports={"lib": {"path": "lib.yaml", "sha256": "0" * 64}})
expect_err("EVL-09", "ハッシュの不一致", lambda: run_src(d, {"lib.yaml": LIB}))
d = mini(imports={"lib": {"path": "lib.yaml", "sha256": h}})
lv(d)["include"] = [{"component": "lib.c", "as": "k"}]
r = run_src(d, {"lib.yaml": LIB})
check("ライブラリの部品を取り込む", "k_zz" in lv(r)["nodes"] and r["provenance"]["imports"]["lib"] == h)

# 規則
M = SPEC / "examples/mansion.src.yaml"
src = yaml.safe_load(M.read_text(encoding="utf-8"))


def mansion(mut):
    d = copy.deepcopy(src)
    mut(d)
    p = SPEC / "examples" / "_tmp_eval.yaml"
    p.write_text(yaml.safe_dump(d, allow_unicode=True, sort_keys=False), encoding="utf-8")
    try:
        return E.Evaluator(p).run()
    finally:
        p.unlink()


expect_err("EVL-10", "条件が読む値を規則が変える", lambda: mansion(lambda d: d["rules"].append(
    {"id": "bad", "when": "=unit.facing == \"S\"", "add": [{"level": "lv", "openings": []}]})))
expect_err("EVL-13", "追加内容が unit を参照", lambda: mansion(lambda d: d["rules"][0]["add"][0]["equipment"][0]["mount"].update(
    {"offset_mm": "=if(unit.corner, 700, 800)"})))
expect_err("EVL-02", "存在しない事実", lambda: mansion(lambda d: d["rules"].append(
    {"id": "bad", "when": "=unit.sunny", "add": [{"level": "lv", "equipment": []}]})))
expect_err("EVL-15", "不明(null)の事実を条件に使う", lambda: mansion(lambda d: (
    d["buildings"][0].update(kind="detached"), d["rules"].append(
        {"id": "x", "when": "=unit.top_floor", "add": [{"level": "lv", "equipment": []}]}))))
expect_err("EVL-16", "規則の前の展開結果が検証を通らない", lambda: mansion(lambda d: d["buildings"][0]["units"][0].update(type="nope")))
r = E.Evaluator(M).run()
b = r["buildings"][0]
check("90戸に展開", len(b["units"]) == 90)
check("規則で型が分かれる", {t["id"] for t in b["unit_types"]} == {"type_1k", "type_1k__corner_outlet", "type_1k__corner_outlet__top_dryer"})
check("角部屋は各階 1 号室", r["provenance"]["rules_applied"]["corner_outlet"] == [f"u{f}01" for f in range(2, 11)])
check("最上階の角部屋だけ", r["provenance"]["rules_applied"]["top_dryer"] == ["u1001"])
u = {x["id"]: x for x in b["units"]}
check("偶数号室は反転して右端が原点", u["u504"]["mirror"] is True and u["u504"]["placement"]["origin"] == [4 * 3640, 0])
check("ライブラリの浴槽はパラメータで決まる", any(f["id"] == "core_ub_tub" for L in b["unit_types"][0]["levels"] for f in L["fixtures"]))
r2 = E.Evaluator(M, {"kitchen": "gas"}).run()
hob = next(f for f in r2["buildings"][0]["unit_types"][0]["levels"][0]["fixtures"] if f["id"] == "hob")
check("パラメータの上書きで分岐", hob["spec"] == {"fuel": "gas", "burners": 3}, str(hob["spec"]))
check("同じ入力からは同じ結果", E.Evaluator(M).run() == r)

# 変更文書
C = SPEC / "examples/apartment_reform.changes.yaml"
chg = yaml.safe_load(C.read_text(encoding="utf-8"))


def changes(mut):
    c = copy.deepcopy(chg)
    mut(c)
    p = SPEC / "examples" / "_tmp.changes.yaml"
    p.write_text(yaml.safe_dump(c, allow_unicode=True, sort_keys=False), encoding="utf-8")
    try:
        return E.apply_changes(p)
    finally:
        p.unlink()


r = changes(lambda c: None)
L = r["buildings"][0]["unit_types"][0]["levels"][0]
check("変更: set", next(s for s in L["spaces"] if s["id"] == "room")["floor_finish"] == "tatami")
check("変更: add と remove", any(q["id"] == "out_w3" for q in L["equipment"]) and not any(q["id"] == "out_w2" for q in L["equipment"]))
check("変更: 来歴に変更文書のハッシュ", len(r["provenance"]["changes"]) == 1)
expect_err("CHG-01", "対象がない", lambda: changes(lambda c: c["changes"].append({"op": "remove", "target": "type_1k/nothing"})))
expect_err("CHG-01", "対象が1つに決まらない", lambda: changes(lambda c: c["changes"].append({"op": "remove", "target": "room"})))
expect_err("CHG-02", "基準のハッシュ不一致", lambda: changes(lambda c: c["base"].update(sha256="0" * 64)))
expect_err("CHG-03", "replace で id を変える", lambda: changes(lambda c: c["changes"].append(
    {"op": "replace", "target": "type_1k/tv1", "value": {"id": "tv9", "type": "tv_outlet", "mount": {"kind": "unit"}}})))
expect_err("CHG-04", "適用結果が検証を通らない", lambda: changes(lambda c: c["changes"].append(
    {"op": "remove", "target": "type_1k/room"})))

# 展開結果の約束(恒等性の前提)
d = mini()
d["buildings"][0]["ext"] = {"acme": {"formula": "=1+1", "tmpl": "{x}"}}
check("ext の中は評価しない", run_src(d)["buildings"][0]["ext"] == {"acme": {"formula": "=1+1", "tmpl": "{x}"}})
d = mini()
d["buildings"][0][True] = 1
expect_err("EVL-12", "文字列でないキー(YAML 1.1 の yes など)", lambda: run_src(d))
sys.path.insert(0, str(TOOLS))
from validate import validate  # noqa: E402
d = copy.deepcopy(MIN)
d["buildings"][0]["name"] = "{棟}"
check("テキストに半角の波括弧は書けない(SCH-01)", any(c == "SCH-01" for _, c, _ in validate(d).errors))
d = copy.deepcopy(MIN)
lv(d)["spaces"][0]["id"] = "exterior"
check("exterior は id にできない(ID-01)", any(c == "ID-01" for _, c, _ in validate(d).errors))

# 恒等性: 展開結果をもう一度評価しても変わらない
for p in sorted((SPEC / "examples").glob("*.yaml")):
    if p.name.endswith((".src.yaml", ".changes.yaml")):
        continue
    a = yaml.safe_load(p.read_text(encoding="utf-8"))
    b = E.Evaluator(p).run()
    a.pop("provenance", None)
    b.pop("provenance")
    check(f"恒等性 {p.name}", a == b)
for p in sorted((SPEC / "examples/build").glob("*.resolved.yaml")):
    a = yaml.safe_load(p.read_text(encoding="utf-8"))
    b = E.Evaluator(p).run()
    check(f"恒等性 {p.name}", {k: v for k, v in a.items() if k != "provenance"} == {k: v for k, v in b.items() if k != "provenance"})

print(f"test_eval: {ok} 件成功 / {fail} 件失敗")

# ------------------------------------------------------------------ 規則コードの網羅
rules = yaml.safe_load((SPEC / "definitions/rules.yaml").read_text(encoding="utf-8"))
codes = {r["code"] for r in rules}
tr = (TOOLS / "test_rules.py").read_text(encoding="utf-8")
tb = (TOOLS / "test_build.py").read_text(encoding="utf-8")
covered = TESTED | set(re.findall(r'@case2?\((?:[A-Z]+, )?"([A-Z0-9]+-\d+)"', tr)) | set(re.findall(r"\b([A-Z]{3,4}-\d\d)\b", tb))
missing = sorted(codes - covered)
print(f"規則コードの確認: {len(codes) - len(missing)} / {len(codes)} 件" + (f"（未確認: {', '.join(missing)}）" if missing else ""))
sys.exit(1 if fail else 0)
