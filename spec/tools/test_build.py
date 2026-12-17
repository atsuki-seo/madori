#!/usr/bin/env python3
"""導出値の確認: 手計算や独立した方法で求めた値と、build.py の結果が一致するか。"""
import copy
import sys
from pathlib import Path

import yaml
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
import geom  # noqa: E402
from build import build  # noqa: E402

EX = Path(__file__).resolve().parent.parent / "examples"
load = lambda n: yaml.safe_load((EX / f"{n}.yaml").read_text(encoding="utf-8"))
ok = fail = 0


def check(title, got, want, tol=0):
    global ok, fail
    good = got == want if tol == 0 else abs(got - want) <= tol * abs(want)
    ok += good
    fail += not good
    print(f"{'✓' if good else '✗'} {title}: {got}" + ("" if good else f"（期待 {want}）"))


def unit(res, uid):
    return next(u for u in res["units"] if u["unit"] == uid)


def space(u, sid):
    return next(s for s in u["spaces"] if s["space"] == sid)


# 1. 長方形の面積と内法(手計算)
r = build(load("minimal_1k"), "t")
u = unit(r, "u101")
check("1K 洋室の面積 2730×3640", space(u, "room")["area_mm2"], 2730 * 3640)
check("1K 洋室の内法 (2730-75-50)×(3640-75-75)", space(u, "room")["inner_area_mm2"], 2605 * 3490)
check("1K 畳数 floor(9937200×10÷1620000)÷10", space(u, "room")["jo"], 6.1)
check("1K 坪 floor(16562000×3025÷10^8)÷100", u["area"]["tsubo"], 5.01)
check("1K 間取り表記", u["layout"]["code"], "1K")
check("1K 向き(南の掃き出し窓)", u["facing"]["dir8"], "S")
check("反転した102も同じ面積", unit(r, "u102")["area"]["floor_area_mm2"], u["area"]["floor_area_mm2"])

# 2. 北の向きを変えると向きが変わる
d = load("minimal_1k")
d["buildings"][0]["units"][0]["north_deg"] = 90
check("北を右(90°)にすると南向きの窓は東", unit(build(d, "t"), "u101")["facing"]["dir8"], "E")

# 3. LDKの格下げ: 小さいキッチンを LDK と宣言 → K
d = load("minimal_1k")
next(s for s in d["buildings"][0]["unit_types"][0]["levels"][0]["spaces"] if s["id"] == "kitchen")["kind"] = "ldk"
rr = build(d, "t")
check("4.0畳の LDK は K と表記", unit(rr, "u101")["layout"]["code"], "1K")
check("格下げの警告 DRV-03", any(i["code"] == "DRV-03" for i in rr["issues"]), True)

# 4. 建物の階と配置から: 壁の先・角部屋・最上階・ロフト
r = build(load("apartment"), "t")
u201, u202, u203 = (unit(r, x) for x in ("u201", "u202", "u203"))
b = lambda u, e: next(x["value"] for x in u["beyond"] if x["edge"] == e)
check("201 西の壁の先", b(u201, "e_ea"), "outdoor")
check("201 東の壁の先", b(u201, "e_bc"), "other_unit")
check("202(反転) 西の壁の先", b(u202, "e_ea"), "other_unit")
check("203 東の壁の先(共用階段)", b(u203, "e_bc"), "common_area")
check("201 北の壁の先(外廊下)", b(u201, "e_mn"), "common_area")
check("201 は角部屋", u201["corner"]["value"], True)
check("202 は角部屋でない", u202["corner"]["value"], False)
check("203 は角部屋でない", u203["corner"]["value"], False)
check("最上階", u201["floors"]["top_floor"], True)
check("ロフトは床面積に入らない", u201["area"]["floor_area_mm2"], 3640 * 7280)
check("ロフトの高さ(下の階の床から)", next(x for x in u201["area"]["by_level"] if x["level"] == "lv_loft")["elevation_mm"], 2250)
check("ロフトは階として数えない", [x["number"] for x in u201["floors"]["storeys"]], [2])

# 5. 円弧・穴を含む面積を、細かい折れ線で近似した面積と比べる
r = build(load("cottage"), "t")
u = unit(r, "house")
ldk = space(u, "ldk")
geom.ARC_TOL_MM = 0.001
pts = geom.edge_points((0, 0), (5460, 0), -600)[:-1] + [(5460, 0), (5460, 4550), (2730, 4550), (2730, 1820), (0, 1820)]
approx = Polygon(pts, [[(2184, 819), (2548, 819), (2548, 1183), (2184, 1183)]]).area
check("曲線の壁と独立柱を含むLDKの面積(近似との差 0.001%以内)", ldk["area_mm2"], approx, tol=1e-5)
check("LDKの内法が計算できる", ldk["inner_area_mm2"] is not None and ldk["inner_area_mm2"] < ldk["area_mm2"], True)
check("1LDK", u["layout"]["code"], "1LDK")
check("土間の天井高は土間の床から", space(u, "genkan")["ceiling_height"]["min_mm"], 2550)

# 6. 壁厚が途中で変わる一直線の辺: 節点で直角に段差を作る
steps = [((0, 0), (2000, 0), 0, 200), ((2000, 0), (4000, 0), 0, 100), ((4000, 0), (4000, 4000), 0, 200),
         ((4000, 4000), (0, 4000), 0, 200), ((0, 4000), (0, 0), 0, 200)]
check("壁厚が途中で変わる辺の内法", geom.offset_ring_area(steps, True)[0], 1900 * 3800 + 1900 * 3850)


# 導出時の注意(DRV)
def issue_codes(d):
    return {i["code"] for i in build(d, "t")["issues"]}


d = load("minimal_1k")
for L in d["buildings"][0]["unit_types"][0]["levels"]:
    for e in L["edges"]:
        if e["kind"] == "wall":
            e["wall"].pop("thickness_mm", None)
check("壁厚が不明なら内法を出さず DRV-01", "DRV-01" in issue_codes(d), True)
d = load("minimal_1k")
for s_ in d["buildings"][0]["unit_types"][0]["levels"][0]["spaces"]:
    if s_["kind"] == "western":
        s_["kind"] = "closet"
check("居室が無いと DRV-02", "DRV-02" in issue_codes(d), True)
d = load("minimal_1k")
for o in d["buildings"][0]["unit_types"][0]["levels"][0]["openings"]:
    if o["kind"] == "window":
        o.pop("height_mm")
check("窓の高さが不明なら DRV-04", "DRV-04" in issue_codes(d), True)
d = load("minimal_1k")
for o in d["buildings"][0]["unit_types"][0]["levels"][0]["openings"]:
    if o["kind"] == "window":
        o["height_mm"] = 300
check("窓が床面積の1/7に届かないと DRV-05", "DRV-05" in issue_codes(d), True)

print(f"\n{ok}/{ok + fail} 件一致")
sys.exit(1 if fail else 0)
