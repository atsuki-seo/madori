#!/usr/bin/env python3
"""検証規則が実際に違反を検出するかの確認。正しい文書を1か所ずつ壊し、期待した規則コードが出るかを見る。"""
import copy
import sys
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from validate import validate  # noqa: E402

BASE = yaml.safe_load((Path(__file__).resolve().parent.parent / "examples/house.yaml").read_text(encoding="utf-8"))


def lv(d, i=0):
    return d["buildings"][0]["unit_types"][0]["levels"][i]


def find(items, **kw):
    return next(x for x in items if all(x.get(k) == v for k, v in kw.items()))


def window_on_ld(d):
    L = lv(d)
    return next(o for o in L["openings"] if o["kind"] == "window" and o.get("window", {}).get("sill_mm") == 0)


CASES = []


def case(code, title):
    def deco(fn):
        CASES.append((code, title, fn))
        return fn
    return deco


@case("SCH-01", "未定義の項目を書く")
def _(d): lv(d)["spaces"][0]["color"] = "red"


@case("SCH-01", "語彙にない種類(誤字)")
def _(d): lv(d)["spaces"][0]["kind"] = "westen"


@case("SCH-01", "長さを単位付き文字列で書く")
def _(d): lv(d)["openings"][0]["width_mm"] = "800mm"


@case("SCH-01", "賃貸と売買の両方を書く")
def _(d): d["listing"]["rent"] = {"rent_yen": 1}


@case("SCH-01", "敷金を円と月数の両方で書く")
def _(d):
    d["listing"] = {"target": d["listing"]["target"], "transaction": "rent",
                    "rent": {"rent_yen": 80000, "deposit": {"yen": 80000, "months": 1}}}


@case("ID-01", "idの重複")
def _(d): lv(d)["spaces"][1]["id"] = lv(d)["spaces"][0]["id"]


@case("REF-01", "存在しない辺を参照")
def _(d): lv(d)["openings"][0]["edge"] = "nope"


@case("GEO-03", "辺の途中にノードがある(T字を分割していない)")
def _(d):
    L = lv(d)
    e = find(L["edges"], kind="wall")
    (x1, y1), (x2, y2) = L["nodes"][e["from"]], L["nodes"][e["to"]]
    L["nodes"]["nx"] = [(x1 + x2) // 2, (y1 + y2) // 2]


@case("GEO-07", "空間が重なる")
def _(d):
    L = lv(d)
    s = copy.deepcopy(L["spaces"][0])
    s["id"] = "dup_space"
    L["spaces"].append(s)


@case("OPN-02", "開口が辺からはみ出す")
def _(d): window_on_ld(d)["width_mm"] = 99999


@case("OPN-03", "同じ辺の開口が重なる")
def _(d):
    w = window_on_ld(d)
    o = copy.deepcopy(w)
    o["id"] = "w_dup"
    lv(d)["openings"].append(o)


@case("OPN-04", "ドアが接していない部屋に開く")
def _(d):
    L = lv(d)
    door = next(o for o in L["openings"] if o["kind"] == "door")
    door["door"]["into"] = find(L["spaces"], kind="bathroom")["id"]


@case("OPN-05", "片開きドアに吊元が無い")
def _(d): next(o for o in lv(d)["openings"] if o["kind"] == "door")["door"].pop("hinge")


@case("FIX-01", "器具が部屋からはみ出す")
def _(d): lv(d)["fixtures"][0]["center"] = [99999, 99999]


@case("EQP-02", "コンセントが掃き出し窓の中にある")
def _(d):
    w = window_on_ld(d)
    lv(d)["equipment"].append({"id": "bad_outlet", "type": "outlet", "spec": {"gangs": 2},
                               "mount": {"kind": "wall", "edge": w["edge"], "face": "ld",
                                         "offset_mm": w["offset_mm"] + 100, "height_mm": 250}})


@case("EQP-04", "位置のある設備に数量を書く")
def _(d): next(q for q in lv(d)["equipment"] if q["mount"]["kind"] == "wall")["quantity"] = 3


@case("EQP-01", "設備の向きが接していない部屋")
def _(d):
    L = lv(d)
    q = next(q for q in L["equipment"] if q["mount"]["kind"] == "wall")
    q["mount"]["face"] = find(L["spaces"], kind="bathroom")["id"]


@case("EDG-01", "片側しか空間がない辺を仮想境界にする")
def _(d):
    L = lv(d)
    e = next(e for e in L["edges"] if e["kind"] == "wall" and not any(o["edge"] == e["id"] for o in L["openings"])
             and not any(q["mount"].get("edge") == e["id"] for q in L.get("equipment", []))
             and sum(1 for s in L["spaces"] for a, b in zip(s["boundary"], s["boundary"][1:] + s["boundary"][:1])
                     if {a, b} == {e["from"], e["to"]}) == 1)
    e["kind"] = "virtual"
    e.pop("wall", None)


@case("EDG-04", "屋内に接する辺を手すりにする")
def _(d):
    L = lv(d)
    e = next(e for e in L["edges"] if e["kind"] == "wall" and not any(o["edge"] == e["id"] for o in L["openings"])
             and not any(q["mount"].get("edge") == e["id"] for q in L.get("equipment", [])))
    e["kind"] = "railing"
    e.pop("wall", None)


@case("STR-01", "階段が自分のレベルに上がる")
def _(d):
    L = lv(d)
    find(L["spaces"], kind="stairs")["spec"]["to_level"] = L["id"]


APT = yaml.safe_load((Path(__file__).resolve().parent.parent / "examples/apartment.yaml").read_text(encoding="utf-8"))
COT = yaml.safe_load((Path(__file__).resolve().parent.parent / "examples/cottage.yaml").read_text(encoding="utf-8"))
CASES2 = []


def case2(base, code, title):
    def deco(fn):
        CASES2.append((base, code, title, fn))
        return fn
    return deco


def alv(d):
    return d["buildings"][0]["unit_types"][0]["levels"][0]


def aeq(d, i):
    return find(alv(d)["equipment"], id=i)


@case2(COT, "ARC-01", "半円より大きい弧")
def _(d): find(lv(d)["edges"], id="w_ab")["arc"]["sagitta_mm"] = -3000


@case2(COT, "H3D-02", "勾配天井の高さが平面にならない")
def _(d): find(lv(d)["spaces"], id="ldk")["ceiling"]["heights"]["h"] = 3500


@case2(COT, "H3D-01", "勾配天井の高さが足りないノードがある")
def _(d): del find(lv(d)["spaces"], id="ldk")["ceiling"]["heights"]["h"]


@case2(COT, "ROOF-01", "屋根面の高さが平面にならない")
def _(d): d["buildings"][0]["roof"]["planes"][0]["heights"]["r3"] = 5100


@case2(APT, "BLD-01", "建物の階があるのに配置の無い住戸")
def _(d):
    u = d["buildings"][0]["units"][2]
    u.pop("placement")
    u.update({"floor": 2, "north_deg": 0})


@case2(APT, "SCH-01", "配置した住戸に角部屋を入力する(計算で出す値)")
def _(d): d["buildings"][0]["units"][0]["corner"] = True


@case2(APT, "BLD-03", "住戸どうしが重なる")
def _(d): d["buildings"][0]["units"][2]["placement"]["origin"] = [3640, 0]


@case2(APT, "BLD-04", "建物の階があるのに壁の先を入力する")
def _(d): find(alv(d)["edges"], id="e_ea")["wall"]["beyond"] = "outdoor"


@case2(APT, "BLD-05", "建物の階があるのにレベルの高さを入力する")
def _(d): alv(d)["elevation_mm"] = 0


@case2(APT, "BLD-06", "住戸の中に共用廊下を置く")
def _(d): find(alv(d)["spaces"], id="kitchen")["kind"] = "common_corridor"


@case2(APT, "BLD-08", "共用部の仮想境界の先に住戸が無い")
def _(d): d["buildings"][0]["units"][2]["placement"]["origin"] = [7280, 20000]


@case2(APT, "ELE-01", "存在しない回路につなぐ")
def _(d): aeq(d, "out_w1")["circuit"] = "c9"


@case2(APT, "ELE-02", "200Vのエアコンを100Vの回路につなぐ")
def _(d): aeq(d, "ac")["spec"]["voltage"] = 200


@case2(APT, "ELE-03", "スイッチでテレビ端子を操作する")
def _(d): aeq(d, "sw_w")["controls"] = ["tv1"]


@case2(APT, "ELE-04", "3路スイッチの片方だけが組にいる")
def _(d): aeq(d, "sw_k2")["group"] = "g_other"


@case2(APT, "ELE-05", "1つの照明を別々のスイッチで操作する")
def _(d): aeq(d, "sw_e")["controls"] = ["dl_e", "light_w"]


@case2(APT, "SCH-01", "回路を持たない設備(テレビ端子)に回路を書く")
def _(d): aeq(d, "tv1")["circuit"] = "c2"


@case2(APT, "LAY-01", "家具が部屋からはみ出す")
def _(d): d["buildings"][0]["unit_types"][0]["layouts"][0]["items"][0]["center"] = [3400, 1500]


MIN = yaml.safe_load((Path(__file__).resolve().parent.parent / "examples/minimal_1k.yaml").read_text(encoding="utf-8"))


def loft(d):
    return d["buildings"][0]["unit_types"][0]["levels"][1]


@case2(APT, "SCH-01", "レベルの種類(階/中間層)を書かない")
def _(d): alv(d).pop("kind")


@case2(APT, "MEZ-01", "中間層に居室を置く")
def _(d):
    sp = find(loft(d)["spaces"], id="loft")
    sp["kind"] = "western"
    sp.pop("spec")


@case2(APT, "MEZ-02", "中間層の高さを書かない")
def _(d): loft(d).pop("elevation_mm")


@case2(APT, "MEZ-02", "一番下のレベルを中間層にする")
def _(d): alv(d)["kind"] = "mezzanine"; alv(d)["elevation_mm"] = 0


@case2(APT, "MEZ-03", "ロフトの下の部屋の天井がロフトの床より高い")
def _(d): find(alv(d)["spaces"], id="bath")["ceiling"]["height_mm"] = 2400


@case2(COT, "MEZ-04", "吹き抜けの下の天井が中間層の床より低い")
def _(d): find(lv(d)["spaces"], id="ldk")["ceiling"] = {"height_mm": 2300}


@case2(APT, "EDG-05", "部屋とバルコニーの間を仮想境界にする")
def _(d):
    e = find(alv(d)["edges"], id="e_ab")
    e["kind"] = "virtual"
    e.pop("wall")
    alv(d)["openings"] = [o for o in alv(d)["openings"] if o["edge"] != "e_ab"]
    alv(d)["equipment"] = [q for q in alv(d)["equipment"] if q["mount"].get("edge") != "e_ab"]


@case2(COT, "EDG-06", "独立柱の外周を仮想境界にする")
def _(d):
    e = find(lv(d)["edges"], id="col_1")
    e["kind"] = "virtual"
    e.pop("wall")


@case2(APT, "FIX-02", "位置を持つ器具を「なし」にする")
def _(d): find(alv(d)["fixtures"], id="fridge")["status"] = "absent"


@case2(APT, "OPN-06", "窓の上端が天井より高い")
def _(d): find(alv(d)["spaces"], id="room")["ceiling"]["height_mm"] = 1900


@case2(APT, "EQP-07", "エアコンの取付高さが天井より高い")
def _(d): aeq(d, "ac")["mount"]["height_mm"] = 3700


@case2(MIN, "ROOF-03", "建物の階が無く住戸が2つある建物に屋根を書く")
def _(d):
    d["buildings"][0]["roof"] = {"nodes": {"a": [0, 0], "b": [4550, 0], "c": [4550, 3640]},
                                 "planes": [{"id": "rf", "boundary": ["a", "b", "c"], "heights": {"a": 3000, "b": 3000, "c": 3500}}]}


@case2(COT, "SITE-01", "接道の辺の番号が敷地の辺の数を超える")
def _(d): d["site"]["roads"][0]["boundary_edge"] = 9


@case2(COT, "SITE-04", "建物が敷地からはみ出す")
def _(d): d["buildings"][0]["placement"]["origin"] = [12000, 4000]


@case2(APT, "UNT-02", "部屋番号が重複する")
def _(d): d["buildings"][0]["units"][1]["room_number"] = "201"


@case2(MIN, "UNT-03", "住戸の階が建物の階数を超える")
def _(d): d["buildings"][0]["units"][0]["floor"] = 3


@case2(APT, "BLD-09", "総戸数が書いた住戸より少ない")
def _(d): d["buildings"][0]["total_units"] = 2


@case2(APT, "BLD-10", "建物の階が階数の範囲外")
def _(d): d["buildings"][0]["floors_above"] = 1


@case2(APT, "EXT-01", "同じ不動産IDを2つの住戸に付ける")
def _(d): d["buildings"][0]["units"][1]["external_ids"] = {"fudosan_id": "1234567890123-0201"}


# ---- 残りの規則(エラーと警告)
def far_pair(L):
    ks = list(L["nodes"])
    return max(((a, b) for a in ks for b in ks), key=lambda p: (L["nodes"][p[0]][0] - L["nodes"][p[1]][0]) ** 2 + (L["nodes"][p[0]][1] - L["nodes"][p[1]][1]) ** 2)


@case("GEO-01", "長さ0の辺")
def _(d):
    L = lv(d)
    a = next(iter(L["nodes"]))
    L["nodes"]["zz"] = list(L["nodes"][a])
    L["edges"].append({"id": "e_zero", "from": a, "to": "zz", "kind": "virtual"})


@case("GEO-02", "同じノードの組を結ぶ辺が2本")
def _(d):
    e = copy.deepcopy(find(lv(d)["edges"], kind="wall"))
    e["id"] = "e_twin"
    lv(d)["edges"].append(e)


@case("GEO-04", "辺どうしが交差する")
def _(d):
    a, b = far_pair(lv(d))
    lv(d)["edges"].append({"id": "e_cross", "from": a, "to": b, "kind": "virtual"})


@case("GEO-05", "境界の順番が辺でつながらない")
def _(d):
    s = next(x for x in lv(d)["spaces"] if len(x["boundary"]) == 4)
    b = s["boundary"]
    s["boundary"] = [b[0], b[2], b[1], b[3]]


@case("GEO-06", "同じ辺の同じ側に空間が2つ")
def _(d):
    s = copy.deepcopy(lv(d)["spaces"][0])
    s["id"] = "dup_side"
    lv(d)["spaces"].append(s)


@case("GEO-08", "どの空間にも属さない辺(警告)")
def _(d):
    L = lv(d)
    L["nodes"].update({"y1": [90000, 90000], "y2": [91000, 90000]})
    L["edges"].append({"id": "e_lonely", "from": "y1", "to": "y2", "kind": "virtual"})


@case2(APT, "EDG-03", "バルコニーにしか接しない壁(警告)")
def _(d):
    e = find(alv(d)["edges"], id="e_qb")
    e["kind"] = "wall"
    e["wall"] = {"thickness_mm": 100}


@case2(APT, "REF-02", "住戸の型に別の住戸の id")
def _(d): d["buildings"][0]["units"][0]["type"] = "u202"


@case("REF-03", "存在しないノードを結ぶ辺")
def _(d): lv(d)["edges"].append({"id": "e_ghost", "from": "ghost", "to": next(iter(lv(d)["nodes"])), "kind": "virtual"})


@case("H3D-03", "床が天井より高い")
def _(d): find(lv(d)["spaces"], id="toilet")["floor_offset_mm"] = 2600


@case("STR-02", "階段の動線が階段の外")
def _(d): find(lv(d)["spaces"], id="stairs")["spec"]["run"]["to"] = [9000, 9000]


@case("STR-03", "吹き抜けの階段が階段以外を指す")
def _(d): find(lv(d, 1)["spaces"], id="stairwell")["spec"]["stairs"] = "toilet"


@case("UNT-01", "レベルの order が連番でない")
def _(d): lv(d, 1)["order"] = 5


@case2(APT, "EDG-02", "両側に空間がある壁に壁の先を書く")
def _(d): find(alv(d)["edges"], id="e_dc")["wall"]["beyond"] = "outdoor"


@case2(APT, "OPN-01", "手すりに窓を付ける")
def _(d): find(alv(d)["openings"], kind="window")["edge"] = "e_pq"


@case2(APT, "EQP-03", "天井の照明が部屋の外")
def _(d): aeq(d, "light_w")["mount"]["at"] = [99999, 99999]


@case2(APT, "EQP-05", "壁のテレビ端子を「なし」にする")
def _(d): aeq(d, "tv1")["status"] = "absent"


@case2(APT, "EQP-06", "住戸全体の設備をレベルに書く")
def _(d): alv(d)["equipment"].append({"id": "v24b", "type": "ventilation_24h", "mount": {"kind": "unit"}})


@case2(APT, "BLD-02", "2層の住戸を置くのに上の階が無い")
def _(d):
    lf = d["buildings"][0]["unit_types"][0]["levels"][1]
    lf["kind"] = "storey"
    lf.pop("elevation_mm", None)


@case2(APT, "BLD-07", "建物の階の番号が重複")
def _(d):
    f = copy.deepcopy(d["buildings"][0]["floors"][0])
    f["id"] = "bf2b"
    d["buildings"][0]["floors"].append(f)


@case2(COT, "ROOF-02", "屋根面が重なる")
def _(d):
    p = copy.deepcopy(d["buildings"][0]["roof"]["planes"][0])
    p["id"] = "roof_2"
    d["buildings"][0]["roof"]["planes"].append(p)


@case2(COT, "SITE-02", "敷地が無いのに建物の位置を書く")
def _(d): d.pop("site")


@case2(COT, "SITE-03", "駐車場が敷地からはみ出す")
def _(d): d["site"]["parking"][0]["boundary"] = [[14000, 0], [17000, 0], [17000, 5000], [14000, 5000]]


def new_codes(base_doc, d):
    """エラーはすべて、警告は元の文書に無かったものだけを数える。"""
    before = {c for _, c, _ in validate(copy.deepcopy(base_doc)).items}
    return {c for sev, c, _ in validate(d).items if sev == "error" or c not in before}


def main():
    base = validate(copy.deepcopy(BASE))
    assert not base.errors, base.errors
    ok = 0
    for code, title, fn in CASES:
        d = copy.deepcopy(BASE)
        fn(d)
        codes = new_codes(base_doc if False else BASE, d)
        hit = code in codes
        ok += hit
        print(f"{'✓' if hit else '✗'} {code:7} {title}" + ("" if hit else f"   → 検出: {sorted(codes) or 'なし'}"))
    for base_doc, code, title, fn in CASES2:
        assert not validate(copy.deepcopy(base_doc)).errors
        d = copy.deepcopy(base_doc)
        fn(d)
        codes = new_codes(base_doc, d)
        hit = code in codes
        ok += hit
        print(f"{'✓' if hit else '✗'} {code:7} {title}" + ("" if hit else f"   → 検出: {sorted(codes) or 'なし'}"))
    total = len(CASES) + len(CASES2)
    print(f"\n{ok}/{total} 件で期待どおり検出")
    sys.exit(0 if ok == total else 1)


if __name__ == "__main__":
    main()
