#!/usr/bin/env python3
"""madori 1.0 の参照実装: 検証を通った文書から導出値を計算し、ビルド結果(YAML)を書き出す。

  python3 build.py doc.yaml [out.build.yaml]

計算のしかたは SPEC 9章と rulesets/jp-fair-display.yaml に従う。数値は数値のまま出し、表示用の文字列は作らない。
"""
from __future__ import annotations

import math
import sys
from collections import defaultdict
from pathlib import Path

import yaml
from shapely.geometry import Point

sys.path.insert(0, str(Path(__file__).resolve().parent))
import geom  # noqa: E402
from validate import COMMON, GROUP, OUTDOOR, storey_number, storeys, validate  # noqa: E402

SPEC = Path(__file__).resolve().parent.parent
RULES = yaml.safe_load((SPEC / "rulesets/jp-fair-display.yaml").read_text(encoding="utf-8"))
P = RULES["params"]
GENERATOR = {"name": "madori-reference", "version": "0.2"}


# ------------------------------------------------------------------ 面積
def space_area_mm2(pg, s) -> int:
    _, parts = pg.ring_points(s["boundary"])
    a = abs(geom.ring_signed_area(parts))
    for h in s.get("holes", []):
        a -= abs(geom.ring_signed_area(pg.ring_points(h)[1]))
    return geom.round_half_up(a)


def inner_area_mm2(pg, s):
    """内法面積(SPEC 9.2)。外周は内側へ、穴は空間の側へ、各辺の壁厚の半分だけ寄せる。(値, 不明の理由)"""
    from shapely.geometry import Polygon as _Poly
    total = 0.0
    outline_outer, holes = None, []
    for r_i, ring in enumerate([s["boundary"]] + s.get("holes", [])):
        steps = []
        for a, b in zip(ring, ring[1:] + ring[:1]):
            eid = pg.pair[frozenset((a, b))]
            e = pg.edges[eid]
            if e["kind"] == "virtual":
                t = 0
            elif e["kind"] == "wall" and "thickness_mm" in e.get("wall", {}):
                t = e["wall"]["thickness_mm"]
            else:
                return None, f"辺 {eid} の壁厚が不明"
            sag = pg.sag(eid) or 0
            if sag and e["from"] != a:
                sag = -sag
            steps.append((pg.nodes[a], pg.nodes[b], sag, t))
        ccw = geom.ring_signed_area([(p_, sg) for p_, _, sg, _ in steps]) > 0
        interior_left = ccw if r_i == 0 else not ccw
        area, outline = geom.offset_ring_area(steps, interior_left)
        if r_i == 0:
            total += area
            outline_outer = outline
        else:
            total -= area
            holes.append(outline)
    if not _Poly(outline_outer, holes).is_valid:
        return None, "壁厚に対して空間が狭く、内法の形が成り立たない"
    return geom.round_half_up(total), None


def jo_tenths(mm2: int) -> int:
    return mm2 * 10 // P["tatami_mm2"]


# ------------------------------------------------------------------ 住戸ごとの導出
def derive_unit(b, t, u, floors_by_id, issues):
    U = u["id"]
    placed = "placement" in u
    mirror = u["mirror"]
    rot = u["placement"]["rotation_deg"] if placed else 0
    north = b["north_deg"] if placed else u["north_deg"]

    def true_bearing(v):
        if placed:
            return geom.bearing(geom.transform_vec(v, mirror, rot), north)
        return geom.bearing((-v[0], v[1]) if mirror else v, north)

    # 各レベルの階数と高さ
    if placed:
        base = floors_by_id[u["placement"]["floor"]]["number"]
    else:
        base = u["floor"]

    floors_by_num = {f["number"]: f for f in b.get("floors", [])}
    st_list = storeys(t)
    st_num = {lv["id"]: storey_number(base, i) for i, lv in enumerate(st_list)}

    def level_elevation(lv):
        """住戸の最下の階の床からの高さ。不明なら None。"""
        if lv["kind"] == "storey":
            if placed:
                return floors_by_num[st_num[lv["id"]]]["elevation_mm"] - floors_by_num[base]["elevation_mm"]
            return 0 if lv["id"] == st_list[0]["id"] else lv.get("elevation_mm")
        below = [x for x in st_list if x["order"] < lv["order"]][-1]
        be = level_elevation(below)
        return None if be is None else be + lv["elevation_mm"]
    out_spaces, by_level, conn = [], [], []
    total = inner_total = outdoor = excluded = 0
    inner_known = True
    kinds = defaultdict(list)
    level_of = {}
    for lv in t["levels"]:
        pg = t["geo"][lv["id"]]
        num = st_num.get(lv["id"])
        elev = level_elevation(lv)
        lv_total = 0
        for s in lv["spaces"]:
            a = space_area_mm2(pg, s)
            grp = GROUP[s["kind"]]
            counted = grp not in ("outdoor", "common") and s["kind"] not in P["excluded_from_floor_area"]
            inner, why = (None, None)
            if counted:
                inner, why = inner_area_mm2(pg, s)
                total += a
                lv_total += a
                if inner is None:
                    inner_known = False
                    issues.append({"code": "DRV-01", "severity": "info", "refs": [U, s["id"]],
                                   "message": f"{s['id']} の内法面積を計算できません: {why}"})
                else:
                    inner_total += inner
            elif grp == "outdoor":
                outdoor += a
            else:
                excluded += a
            c = s.get("ceiling", {})
            if "heights" in c:
                ceil = {"min_mm": min(c["heights"].values()), "max_mm": max(c["heights"].values())}
            elif "height_mm" in c:
                ceil = {"min_mm": c["height_mm"], "max_mm": c["height_mm"]}
            elif lv.get("default_ceiling_height_mm") and s["kind"] != "void" and grp != "outdoor":
                ceil = {"min_mm": lv["default_ceiling_height_mm"], "max_mm": lv["default_ceiling_height_mm"]}
            else:
                ceil = None
            fo = s.get("floor_offset_mm", 0)
            out_spaces.append({
                "space": s["id"], "level": lv["id"], "kind": s["kind"], "area_mm2": a, "area_m2": a / 1e6,
                "jo": jo_tenths(a) / 10, "counted_in_floor_area": counted,
                **({"inner_area_mm2": inner} if counted else {}),
                "floor_offset_mm": fo,
                "ceiling_height": None if ceil is None else {"min_mm": ceil["min_mm"] - fo, "max_mm": ceil["max_mm"] - fo},
            })
            kinds[s["kind"]].append(s["id"])
            level_of[s["id"]] = lv["id"]
        by_level.append({"level": lv["id"], "kind": lv["kind"], "floor_number": num, "elevation_mm": elev,
                         "area_mm2": lv_total})
        # つながり(IndoorGML の CellSpace 間の接続に相当)
        for o in lv.get("openings", []):
            if o["kind"] == "window":
                continue
            nb = [x or "exterior" for x in pg.neighbors(o["edge"])]
            conn.append({"via": o["id"], "kind": o["kind"], "between": nb})
        for e in lv["edges"]:
            if e["kind"] == "virtual":
                conn.append({"via": e["id"], "kind": "virtual", "between": [x or "exterior" for x in pg.neighbors(e["id"])]})

    sp = {x["space"]: x for x in out_spaces}

    # 間取り表記
    hab = [i for k in P["habitable_kinds"] for i in kinds[k]]
    svc = [i for k in P["service_kinds"] for i in kinds[k]]
    kit = [i for k in P["kitchen_kinds"] for i in kinds[k]]
    n = len(hab)
    layout = {"habitable": n, "service": len(svc)}
    if n == 0:
        issues.append({"code": "DRV-02", "severity": "warning", "refs": [U], "message": "居室が無いため間取り表記を作れません"})
        layout["code"] = None
    else:
        ktype = "R"
        if kit:
            letters = set("".join(sp[i]["kind"].upper() for i in kit))
            if "K" in letters:
                declared = "LDK" if "L" in letters else "DK" if "D" in letters else "K"
                jt = jo_tenths(sum(sp[i]["area_mm2"] for i in kit))
                key = "single" if n <= 1 else "multi"
                ldk_min, dk_min = P["ldk_min_jo_tenths"][key], P["dk_min_jo_tenths"][key]
                if declared == "LDK":
                    ktype = "LDK" if jt >= ldk_min else "DK" if jt >= dk_min else "K"
                elif declared == "DK":
                    ktype = "DK" if jt >= dk_min else "K"
                else:
                    ktype = "K"
                layout["kitchen"] = {"type": ktype, "declared": declared, "spaces": kit, "jo": jt / 10}
                if ktype != declared:
                    issues.append({"code": "DRV-03", "severity": "warning", "refs": [U] + kit,
                                   "message": f"{declared} の広さの目安に届かないため {ktype} と表記します（{jt / 10}畳）"})
        s_ = len(svc)
        layout["code"] = f"{n}{ktype}" + ("" if not s_ else "+S" if s_ == 1 else f"+{s_}S")

    # 窓: 採光の目安と向き
    wins = []
    for lv in t["levels"]:
        pg = t["geo"][lv["id"]]
        for o in lv.get("openings", []):
            if o["kind"] != "window":
                continue
            for sid in [x for x in pg.neighbors(o["edge"]) if x]:
                if GROUP[pg.spaces[sid]["kind"]] in ("outdoor", "common"):
                    continue
                pt, nrm = pg.outward(o["edge"], sid, o["offset_mm"] + o["width_mm"] / 2)
                wins.append({"opening": o, "space": sid, "normal": nrm})
    num_, den_ = P["daylight_ratio"]
    for sid in hab:
        ws = [w["opening"] for w in wins if w["space"] == sid]
        if any("height_mm" not in o for o in ws):
            issues.append({"code": "DRV-04", "severity": "info", "refs": [U, sid],
                           "message": f"{sid}: 高さが不明な窓があり、採光の目安を判定できません"})
        elif sum(o["width_mm"] * o["height_mm"] for o in ws) * den_ < sp[sid]["area_mm2"] * num_:
            issues.append({"code": "DRV-05", "severity": "warning", "refs": [U, sid],
                           "message": f"{sid}: 窓の面積が床面積の{num_}/{den_}に届きません（居室とせず納戸とする必要がないか確認）"})
    cands = [w for w in wins if w["space"] in kit] or \
            [w for w in wins if hab and w["space"] == min(hab, key=lambda i: (-sp[i]["area_mm2"], i))]
    facing = None
    if cands:
        w = min(cands, key=lambda w: (-w["opening"]["width_mm"], w["opening"]["id"]))
        br = true_bearing(w["normal"])
        facing = {"bearing_deg": geom.round_half_up(br * 10) / 10, "dir8": geom.dir8(br), "opening": w["opening"]["id"]}

    # 壁の先・角部屋・最上階
    beyond, exposure = [], defaultdict(int)
    placed_polys = []
    if placed:
        for u2 in b["units"]:
            if u2["id"] == U:
                continue
            b2 = floors_by_id[u2["placement"]["floor"]]["number"]
            for i2, lv2 in enumerate(storeys(t_by_id[u2["type"]])):
                pg2 = t_by_id[u2["type"]]["geo"][lv2["id"]]
                n2 = storey_number(b2, i2)
                for sid2, poly in pg2.polys.items():
                    pts = [geom.transform(p_, u2["mirror"], u2["placement"]["rotation_deg"], u2["placement"]["origin"])
                           for p_ in poly.exterior.coords]
                    placed_polys.append((n2, u2["id"], sid2, type(poly)(pts)))
    for lv in st_list:
        pg = t["geo"][lv["id"]]
        num = st_num[lv["id"]]
        for eid, e in pg.edges.items():
            nb = pg.neighbors(eid)
            filled = [x for x in nb if x]
            if e["kind"] != "wall" or not filled or eid in pg.hole_edges:
                continue
            inside = [x for x in filled if GROUP[pg.spaces[x]["kind"]] not in ("outdoor", "common")]
            if not inside:
                continue
            L = pg.length(eid)
            mid, nrm = pg.outward(eid, inside[0], L / 2)
            if None in nb:
                if placed:
                    q = geom.transform((mid[0] + nrm[0] * 2, mid[1] + nrm[1] * 2), mirror, rot, u["placement"]["origin"])
                    val = "outdoor"
                    if any(n2 == num and poly.contains(Point(q)) for n2, _, _, poly in placed_polys):
                        val = "other_unit"
                    elif num in floors_by_num and any(poly.contains(Point(q)) for poly in floors_by_num[num]["geo"].polys.values()):
                        val = "common_area"
                    src = "derived"
                else:
                    val, src = e.get("wall", {}).get("beyond"), "input"
                beyond.append({"edge": eid, "level": lv["id"], "value": val, "source": src})
                if val == "outdoor":
                    exposure[geom.round_half_up(true_bearing(nrm)) % 360] += geom.round_half_up(L)
            elif len(inside) == 1 and any(GROUP[pg.spaces[x]["kind"]] == "outdoor" for x in filled):
                exposure[geom.round_half_up(true_bearing(nrm)) % 360] += geom.round_half_up(L)
    if placed:
        dirs = [d for d, l in exposure.items() if l >= P["corner_min_exposure_mm"]]
        corner_val = any(min(abs(a - c), 360 - abs(a - c)) >= P["corner_min_angle_deg"] for a in dirs for c in dirs)
        corner = {"value": corner_val, "source": "derived",
                  "exposures": [{"bearing_deg": d, "length_mm": l} for d, l in sorted(exposure.items())]}
    else:
        corner = {"value": u.get("corner"), "source": "input"}
    storey_levels = st_list
    nums = [st_num[lv["id"]] for lv in st_list]
    # 最上階は共同住宅でだけ意味を持つ
    top_floor = (max(nums) == b["floors_above"]) if b["kind"] in ("mansion", "apartment") and nums else None

    # 設備・特徴
    feats, left = [], []

    def add(code, **kw):
        if not any(f["code"] == code and all(f.get(k) == v for k, v in kw.items()) for f in feats):
            feats.append({"code": code, **kw})

    if kinds["toilet"] and kinds["bathroom"]:
        add("separate_bath_toilet")
    for k in ("walk_in_closet", "shoe_closet", "walk_through_closet", "pantry", "loft", "attic_storage"):
        if kinds[k]:
            add(k)
    space_kind = {x["space"]: x["kind"] for x in out_spaces}
    for lv in t["levels"]:
        for f in lv.get("fixtures", []):
            spc = f.get("spec", {})
            if f.get("status") == "absent":
                continue
            if f["kind"] == "vanity" and space_kind[f["space"]] == "washroom":
                add("independent_vanity")
            if f["kind"] == "washer_space" and GROUP[space_kind[f["space"]]] != "outdoor":
                add("indoor_washer_space")
            if f["kind"] == "kitchen_counter" and spc.get("style") == "face_to_face":
                add("face_to_face_kitchen")
            if f["kind"] == "bathtub" and spc.get("reheating"):
                add("reheating")
            if f["kind"] == "toilet" and spc.get("warm_water_washing"):
                add("warm_water_toilet_seat")
            if f["kind"] == "cooktop" and spc.get("fuel") == "ih":
                add("ih_cooktop")
    eqs = [q for lv in t["levels"] for q in lv.get("equipment", [])] + t.get("equipment", [])
    aircon = defaultdict(int)
    simple = {"floor_heating": "floor_heating", "bathroom_dryer": "bathroom_dryer", "dishwasher": "dishwasher",
              "water_purifier": "water_purifier", "optical_outlet": "optical_outlet", "lan_outlet": "wired_lan",
              "ventilation_24h": "ventilation_24h", "security_camera": "security_camera"}
    for q in eqs:
        st = q.get("status", "installed")
        spc = q.get("spec", {})
        if st == "absent":
            continue
        if st == "left_behind":
            left.append(q["id"])
            continue
        extra = {} if st == "installed" else {"status": st}
        if q["type"] == "aircon":
            aircon[st] += q.get("quantity", 1)
        elif q["type"] in simple:
            add(simple[q["type"]], **extra)
        elif q["type"] == "tv_outlet":
            if {"bs", "cs"} & set(spc.get("bands", [])):
                add("bs_cs", **extra)
            if "catv" in spc.get("bands", []):
                add("catv", **extra)
        elif q["type"] == "intercom" and spc.get("tv_monitor"):
            add("tv_intercom", **extra)
        elif q["type"] == "heater" and "kind" in spc:
            add(f"heater_{spc['kind']}", **extra)
        elif q["type"] == "water_heater" and spc.get("kind") == "eco_cute":
            add("eco_cute", **extra)
        elif q["type"] == "drying_rack":
            m = q["mount"]
            if "space" in m and GROUP[space_kind[m["space"]]] != "outdoor":
                add("indoor_drying", **extra)
    for st, cnt in aircon.items():
        add("aircon", count=cnt, **({} if st == "installed" else {"status": st}))
    if corner["value"]:
        add("corner_unit")
    if top_floor:
        add("top_floor")
    for a in b.get("amenities", []):
        add(a, source="building")

    return {
        "unit": U, "room_number": u.get("room_number"), "type": t["id"], "mirror": mirror,
        "layout": layout,
        "area": {"basis": "wall_center", "floor_area_mm2": total, "floor_area_m2": total / 1e6,
                 "inner_floor_area_mm2": inner_total if inner_known else None,
                 "tsubo": (total * P["tsubo_per_m2_x10000"] // 10 ** 8) / 100,
                 "outdoor_mm2": outdoor, "excluded_mm2": excluded, "by_level": by_level},
        "floors": {"storeys": [{"level": lv["id"], "number": n_} for lv, n_ in zip(storey_levels, nums)],
                   "top_floor": top_floor},
        "facing": facing, "corner": corner, "beyond": beyond,
        "spaces": out_spaces, "connections": conn,
        "features": feats, "left_behind": left,
    }


t_by_id: dict = {}


def build(doc, src: str) -> dict:
    rep = validate(doc)
    if rep.errors:
        raise SystemExit(f"{src}: 検証エラーがあるためビルドできません（validate.py で確認してください）")
    out = {"build": {"generator": GENERATOR, "ruleset": {"id": RULES["id"], "version": RULES["version"]},
                     "source": src, "madori": doc["madori"]},
           "units": [], "issues": [{"code": c, "severity": s, "message": m} for s, c, m in rep.items]}
    for b in doc["buildings"]:
        floors_by_id = {f["id"]: f for f in b.get("floors", [])}
        t_by_id.clear()
        t_by_id.update({t["id"]: t for t in b["unit_types"]})
        for u in b["units"]:
            out["units"].append(derive_unit(b, t_by_id[u["type"]], u, floors_by_id, out["issues"]))
    return out


def main():
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2]) if len(sys.argv) > 2 else (src.parent if src.parent.name == "build" else src.parent / "build") / f"{src.stem.replace('.resolved', '')}.build.yaml"
    dst.parent.mkdir(parents=True, exist_ok=True)
    doc = yaml.safe_load(src.read_text(encoding="utf-8"))
    res = build(doc, src.name)

    class D(yaml.SafeDumper):
        pass

    def flow(d, v):
        flat = all(not isinstance(x, (dict, list)) for x in v) and len(v) <= 12
        return d.represent_sequence("tag:yaml.org,2002:seq", v, flow_style=flat)
    D.add_representer(list, flow)
    dst.write_text(f"# {src.name} のビルド結果（build.py が生成。手で編集しない）\n"
                   + yaml.dump(res, Dumper=D, allow_unicode=True, sort_keys=False, width=140), encoding="utf-8")
    for u in res["units"]:
        print(f"{u['unit']:>6} {u['layout']['code']!s:8} {u['area']['floor_area_m2']:.4f}㎡ "
              f"内法={u['area']['inner_floor_area_mm2'] and u['area']['inner_floor_area_mm2'] / 1e6} "
              f"向き={u['facing'] and u['facing']['dir8']} 角部屋={u['corner']['value']} 最上階={u['floors']['top_floor']} "
              f"特徴={[f['code'] + ('(' + f['status'] + ')' if 'status' in f else '') + ('×' + str(f['count']) if 'count' in f else '') for f in u['features'] if f.get('source') != 'building']}")
    print(f"→ {dst}")


if __name__ == "__main__":
    main()
