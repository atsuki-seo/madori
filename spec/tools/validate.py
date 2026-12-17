#!/usr/bin/env python3
"""madori 1.0 文書の検証: ①JSON Schema(モジュール) ②参照・位相・幾何・高さ・建物・電気の規則(SPEC 8章)。

  python3 validate.py doc.yaml [...]
"""
from __future__ import annotations

import glob
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import jsonschema
import yaml
from referencing import Registry, Resource
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box

sys.path.insert(0, str(Path(__file__).resolve().parent))
import geom  # noqa: E402

SPEC = Path(__file__).resolve().parent.parent
_docs = [json.loads(Path(p).read_text(encoding="utf-8")) for p in glob.glob(str(SPEC / "schemas/*.json"))]
REGISTRY = Registry().with_resources([(d["$id"], Resource.from_contents(d)) for d in _docs])
ROOT_SCHEMA = next(d for d in _docs if d["$id"].endswith("/madori.schema.json"))
VOCAB = json.loads((SPEC / "vocab.ja.json").read_text(encoding="utf-8"))
GROUP = VOCAB["space_group"]
OUTDOOR = {k for k, g in GROUP.items() if g == "outdoor"}
COMMON = {k for k, g in GROUP.items() if g == "common"}
CONTROLLABLE = {"light", "ventilation_fan", "outlet"}


class Report:
    def __init__(self):
        self.items: list[tuple[str, str, str]] = []

    def err(self, code, msg):
        self.items.append(("error", code, msg))

    def warn(self, code, msg):
        self.items.append(("warning", code, msg))

    @property
    def errors(self):
        return [i for i in self.items if i[0] == "error"]


# ------------------------------------------------------------------ 平面(住戸のレベル・建物の階に共通)
class PlaneGeo:
    """1つの平面の位相と幾何。build.py でも使う。"""

    def __init__(self, plane: dict):
        self.plane = plane
        self.nodes = {k: tuple(v) for k, v in plane["nodes"].items()}
        self.edges = {e["id"]: e for e in plane.get("edges", [])}
        self.spaces = {s["id"]: s for s in plane.get("spaces", [])}
        self.pair = {}
        self.side: dict[str, dict[str, str]] = defaultdict(dict)
        self.polys: dict[str, Polygon] = {}
        self.open_edges: list[str] = []
        self.hole_edges: set[str] = set()

    def sag(self, eid):
        return self.edges[eid].get("arc", {}).get("sagitta_mm")

    def ends(self, eid):
        e = self.edges[eid]
        return self.nodes[e["from"]], self.nodes[e["to"]]

    def length(self, eid):
        p, q = self.ends(eid)
        return geom.edge_length(p, q, self.sag(eid))

    def ring_points(self, ring):
        """境界のノード列 → 折れ線の点列と、(点, 進行方向に対する矢高) の列。"""
        pts, parts = [], []
        for a, b in zip(ring, ring[1:] + ring[:1]):
            eid = self.pair.get(frozenset((a, b)))
            sag = self.sag(eid) if eid else None
            if sag and self.edges[eid]["from"] != a:
                sag = -sag
            seg = geom.edge_points(self.nodes[a], self.nodes[b], sag)
            pts += seg[:-1]
            parts.append((self.nodes[a], sag or 0))
        return pts, parts

    def neighbors(self, eid):
        return [self.side[eid].get("left"), self.side[eid].get("right")]

    def valid_target(self, eid, target):
        nb = self.neighbors(eid)
        return target in [x for x in nb if x] or (target == "exterior" and None in nb)

    def outward(self, eid, space_id, s):
        """辺の上で from から長さ s の点と、space から外へ向かう単位法線。"""
        p, q = self.ends(eid)
        pt, (tx, ty) = geom.point_along(p, q, self.sag(eid), s)
        left = (-ty, tx)
        inside_left = self.side[eid].get("left") == space_id
        return pt, ((-left[0], -left[1]) if inside_left else left)


def check_plane(pg: PlaneGeo, where: str, rep: Report, allowed_groups, building_floor=False):
    N = pg.nodes
    # 辺
    for e in pg.edges.values():
        for end in ("from", "to"):
            if e[end] not in N:
                rep.err("REF-03", f"{where} 辺 {e['id']}: ノード「{e[end]}」がありません")
        if e["from"] not in N or e["to"] not in N:
            continue
        if N[e["from"]] == N[e["to"]]:
            rep.err("GEO-01", f"{where} 辺 {e['id']}: 長さが0です")
            continue
        key = frozenset((e["from"], e["to"]))
        if key in pg.pair:
            rep.err("GEO-02", f"{where} 辺 {e['id']} と {pg.pair[key]}: 同じノードの組を結ぶ辺が2本あります")
        pg.pair[key] = e["id"]
        if "arc" in e:
            chord = math.dist(N[e["from"]], N[e["to"]])
            if abs(e["arc"]["sagitta_mm"]) * 2 > chord:
                rep.err("ARC-01", f"{where} 辺 {e['id']}: 矢高が弦の半分を超えています（半円より大きい弧は2本に分ける）")
    lines = {i: LineString(geom.edge_points(*pg.ends(i), pg.sag(i))) for i in pg.edges
             if pg.edges[i]["from"] in N and pg.edges[i]["to"] in N and N[pg.edges[i]["from"]] != N[pg.edges[i]["to"]]}
    for i, ln in lines.items():
        for n, p in N.items():
            if n not in (pg.edges[i]["from"], pg.edges[i]["to"]) and ln.distance(Point(p)) < 0.5:
                rep.err("GEO-03", f"{where} 辺 {i}: ノード「{n}」が辺の途中にあります（辺を分割してください）")
    ids = sorted(lines)
    for k, a in enumerate(ids):
        for b in ids[k + 1:]:
            inter = lines[a].intersection(lines[b])
            if inter.is_empty:
                continue
            shared = {N[pg.edges[a]["from"]], N[pg.edges[a]["to"]]} & {N[pg.edges[b]["from"]], N[pg.edges[b]["to"]]}
            pts = [inter] if inter.geom_type == "Point" else list(getattr(inter, "geoms", []))
            if inter.geom_type not in ("Point", "MultiPoint") or any(
                    min((math.dist((g.x, g.y), s) for s in shared), default=1e9) > 0.5 for g in pts):
                rep.err("GEO-04", f"{where} 辺 {a} と {b} がノード以外で交差・重複しています")

    # 空間
    for s in pg.spaces.values():
        if GROUP[s["kind"]] not in allowed_groups:
            rep.err("BLD-06", f"{where} 空間 {s['id']}: 種類 {s['kind']} はここには置けません"
                    "（共用部は建物の階に、住戸の部屋は住戸のレベルに）")
        rings = [s["boundary"]] + s.get("holes", [])
        ok = True
        for r_i, ring in enumerate(rings):
            if any(n not in N for n in ring):
                rep.err("REF-03", f"{where} 空間 {s['id']}: 境界に存在しないノードがあります")
                ok = False
                continue
            for a, b in zip(ring, ring[1:] + ring[:1]):
                if frozenset((a, b)) not in pg.pair:
                    rep.err("GEO-05", f"{where} 空間 {s['id']}: ノード {a}-{b} を結ぶ辺がありません")
                    ok = False
            if not ok:
                continue
            _, parts = pg.ring_points(ring)
            ccw = geom.ring_signed_area(parts) > 0
            interior_left = ccw if r_i == 0 else not ccw
            for a, b in zip(ring, ring[1:] + ring[:1]):
                eid = pg.pair[frozenset((a, b))]
                if r_i > 0:
                    pg.hole_edges.add(eid)
                sd = "left" if interior_left == (pg.edges[eid]["from"] == a) else "right"
                if sd in pg.side[eid]:
                    rep.err("GEO-06", f"{where} 辺 {eid}: 同じ側に空間 {pg.side[eid][sd]} と {s['id']} が接しています")
                pg.side[eid][sd] = s["id"]
        if not ok:
            continue
        outer, _ = pg.ring_points(s["boundary"])
        holes = [pg.ring_points(h)[0] for h in s.get("holes", [])]
        poly = Polygon(outer, holes)
        if not poly.is_valid:
            rep.err("GEO-05", f"{where} 空間 {s['id']}: 形が自己交差しています")
            continue
        pg.polys[s["id"]] = poly
    sids = sorted(pg.polys)
    for k, a in enumerate(sids):
        for b in sids[k + 1:]:
            if pg.polys[a].intersection(pg.polys[b]).area > 1:
                rep.err("GEO-07", f"{where} 空間 {a} と {b} が重なっています")

    # 辺の種類
    for eid, e in pg.edges.items():
        filled = [x for x in pg.neighbors(eid) if x]
        if not filled:
            rep.warn("GEO-08", f"{where} 辺 {eid}: どの空間の境界でもありません")
            continue
        indoor = [x for x in filled if pg.spaces[x]["kind"] not in OUTDOOR | COMMON]
        if e["kind"] == "virtual" and len(filled) == 2:
            outs = [pg.spaces[x]["kind"] in OUTDOOR | COMMON for x in filled]
            if outs[0] != outs[1]:
                rep.err("EDG-05", f"{where} 辺 {eid}: 屋内と屋外(共用部)の間を仮想境界にはできません")
        if eid in pg.hole_edges and e["kind"] != "wall":
            rep.err("EDG-06", f"{where} 辺 {eid}: 穴(独立柱など)の外周は壁にしてください")
        if e["kind"] == "virtual" and len(filled) < 2:
            if building_floor:
                pg.open_edges.append(eid)       # 住戸で覆われているかは配置の後で調べる(BLD-08)
            else:
                rep.err("EDG-01", f"{where} 辺 {eid}: 仮想境界は両側に空間が必要です")
        if building_floor and e["kind"] == "wall" and "beyond" in e.get("wall", {}):
            rep.err("BLD-04", f"{where} 辺 {eid}: 建物の階の壁に beyond は書けません（空間の無い側は屋外）")
        if e["kind"] == "wall" and all(pg.spaces[x]["kind"] in OUTDOOR for x in filled):
            rep.warn("EDG-03", f"{where} 辺 {eid}: 屋内の空間に接していない壁です")
        if e["kind"] == "wall" and len(filled) == 2 and "beyond" in e.get("wall", {}):
            rep.err("EDG-02", f"{where} 辺 {eid}: 両側に空間がある壁に wall.beyond は書けません")
        if e["kind"] == "railing" and indoor:
            rep.err("EDG-04", f"{where} 辺 {eid}: 屋内の空間に接する辺を手すりにはできません")

    # 開口
    by_edge = defaultdict(list)
    for o in pg.plane.get("openings", []):
        W = f"{where} 開口 {o['id']}"
        if o["edge"] not in pg.edges:
            rep.err("REF-01", f"{W}: 辺「{o['edge']}」がありません")
            continue
        if pg.edges[o["edge"]]["kind"] != "wall":
            rep.err("OPN-01", f"{W}: 開口は壁(kind: wall)にしか付けられません")
        if o["offset_mm"] + o["width_mm"] > pg.length(o["edge"]) + 0.5:
            rep.err("OPN-02", f"{W}: 辺の長さ {pg.length(o['edge']):.0f}mm を超えています")
        by_edge[o["edge"]].append(o)
        for k in ("door", "folding_door"):
            if k in o and not pg.valid_target(o["edge"], o[k]["into"]):
                rep.err("OPN-04", f"{W}: 開く先「{o[k]['into']}」はこの辺に接する空間（または exterior）ではありません")
        if "door" in o:
            leaf = o["door"]["leaf"]
            if leaf in ("single", "unequal") and "hinge" not in o["door"]:
                rep.err("OPN-05", f"{W}: 片開き・親子ドアには hinge（吊元）が必要です")
            if leaf == "double" and "hinge" in o["door"]:
                rep.err("OPN-05", f"{W}: 両開きドアに hinge は書けません")
    for eid, os_ in by_edge.items():
        os_.sort(key=lambda o: o["offset_mm"])
        for a, b in zip(os_, os_[1:]):
            if a["offset_mm"] + a["width_mm"] > b["offset_mm"]:
                rep.err("OPN-03", f"{where} 辺 {eid}: 開口 {a['id']} と {b['id']} が重なっています")
    pg.by_edge = by_edge


def ceiling_at(pg, lv, sid, pt):
    """空間の天井の高さ(レベルの床から, mm)。不明なら None。傾いた天井は平面の式で求める。"""
    c = pg.spaces[sid].get("ceiling", {})
    if "height_mm" in c:
        return c["height_mm"]
    if "heights" in c:
        pts = [(*pg.nodes[n], z) for n, z in c["heights"].items() if n in pg.nodes]
        p0 = pts[0]
        for i in range(1, len(pts)):
            for j in range(i + 1, len(pts)):
                ax, ay, az = (pts[i][k] - p0[k] for k in range(3))
                bx, by, bz = (pts[j][k] - p0[k] for k in range(3))
                nx, ny, nz = ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx
                if nz != 0:
                    return p0[2] - (nx * (pt[0] - p0[0]) + ny * (pt[1] - p0[1])) / nz
        return None
    if pg.spaces[sid]["kind"] in OUTDOOR | {"void"}:
        return None
    return lv.get("default_ceiling_height_mm")


def footprint(item):
    w, d = item["size"]["width_mm"], item["size"]["depth_mm"]
    cx, cy = item["center"]
    return affinity.rotate(box(cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2), item["front_deg"] - 270, origin=(cx, cy))


def check_heights(pg: PlaneGeo, lv, where, rep: Report):
    for s in pg.spaces.values():
        c = s.get("ceiling", {})
        if "heights" in c:
            ring_nodes = s["boundary"] + [n for h in s.get("holes", []) for n in h]
            missing = [n for n in ring_nodes if n not in c["heights"]]
            extra = [n for n in c["heights"] if n not in ring_nodes]
            if missing or extra:
                rep.err("H3D-01", f"{where} 空間 {s['id']}: 天井の高さは境界のすべてのノードに、それだけを書いてください"
                        f"（不足 {missing}・余分 {extra}）")
            elif not geom.coplanar([(*pg.nodes[n], c["heights"][n]) for n in ring_nodes]):
                rep.err("H3D-02", f"{where} 空間 {s['id']}: 天井の高さが1つの平面になっていません")
        if s["kind"] == "void":
            continue
        lows = list(c.get("heights", {}).values()) or ([c["height_mm"]] if "height_mm" in c else
                                                        [lv["default_ceiling_height_mm"]] if lv.get("default_ceiling_height_mm") else [])
        if lows and min(lows) <= s.get("floor_offset_mm", 0):
            rep.err("H3D-03", f"{where} 空間 {s['id']}: 天井が床より低くなっています")


def check_unit_level(pg: PlaneGeo, lv, t, where, rep: Report, ids):
    check_heights(pg, lv, where, rep)
    for f in lv.get("fixtures", []):
        if f.get("status") == "absent":
            rep.err("FIX-02", f"{where} 器具 {f['id']}: 位置を持つ器具を「なし」にはできません")
        if f["space"] not in pg.polys:
            rep.err("REF-01", f"{where} 器具 {f['id']}: 空間「{f['space']}」がこのレベルにありません")
        elif not pg.polys[f["space"]].buffer(0.5).contains(footprint(f)):
            rep.err("FIX-01", f"{where} 器具 {f['id']}: 空間「{f['space']}」からはみ出しています")
    for o in lv.get("openings", []):
        if "height_mm" not in o or o["edge"] not in pg.edges:
            continue
        if o["kind"] == "window":
            bottom = o.get("window", {}).get("sill_mm")
        else:
            bottom = min(pg.spaces[x].get("floor_offset_mm", 0) for x in pg.neighbors(o["edge"]) if x)
        if bottom is None:
            continue
        top = bottom + o["height_mm"]
        for sid in [x for x in pg.neighbors(o["edge"]) if x]:
            mid, _ = pg.outward(o["edge"], sid, o["offset_mm"] + o["width_mm"] / 2)
            ch = ceiling_at(pg, lv, sid, mid)
            if ch is not None and top > ch:
                rep.err("OPN-06", f"{where} 開口 {o['id']}: 上端({top:.0f}mm)が {sid} の天井({ch:.0f}mm)より高くなっています")
    for q in lv.get("equipment", []):
        W = f"{where} 設備 {q['id']}"
        m_ = q["mount"]
        if m_["kind"] == "wall" and "height_mm" in m_ and m_["edge"] in pg.edges and m_["face"] in pg.spaces:
            mid, _ = pg.outward(m_["edge"], m_["face"], min(m_["offset_mm"], pg.length(m_["edge"])))
            ch = ceiling_at(pg, lv, m_["face"], mid)
            if ch is not None and m_["height_mm"] > ch:
                rep.err("EQP-07", f"{W}: 取付高さ({m_['height_mm']}mm)が {m_['face']} の天井({ch:.0f}mm)より高くなっています")
        m = q["mount"]
        if m["kind"] == "unit":
            rep.err("EQP-06", f"{W}: 住戸全体の設備は unit_type.equipment に書いてください")
        if m["kind"] in ("wall", "ceiling", "floor"):
            if q.get("quantity", 1) != 1:
                rep.err("EQP-04", f"{W}: 位置を持つ設備に quantity は書けません（1つずつ書く）")
            if q.get("status") == "absent":
                rep.err("EQP-05", f"{W}: 位置を持つ設備を「なし」にはできません")
        if m["kind"] == "wall":
            if m["edge"] not in pg.edges:
                rep.err("REF-01", f"{W}: 辺「{m['edge']}」がありません")
                continue
            if pg.edges[m["edge"]]["kind"] != "wall":
                rep.err("EQP-01", f"{W}: 壁ではない辺には付けられません")
            if not pg.valid_target(m["edge"], m["face"]):
                rep.err("EQP-01", f"{W}: face「{m['face']}」はこの辺に接する空間（または exterior）ではありません")
            if m["offset_mm"] > pg.length(m["edge"]) + 0.5:
                rep.err("EQP-01", f"{W}: 辺の長さを超えています")
            half = q.get("spec", {}).get("width_mm", 0) / 2
            for o in pg.by_edge.get(m["edge"], []):
                if o["offset_mm"] < m["offset_mm"] + half and m["offset_mm"] - half < o["offset_mm"] + o["width_mm"]:
                    if o["kind"] == "window":
                        bottom = o.get("window", {}).get("sill_mm")
                    else:
                        bottom = min(pg.spaces[x].get("floor_offset_mm", 0) for x in pg.neighbors(o["edge"]) if x)
                    top = None if bottom is None or "height_mm" not in o else bottom + o["height_mm"]
                    h = m.get("height_mm")
                    if h is None or top is None:
                        rep.warn("EQP-02", f"{W}: 開口 {o['id']} と横位置が重なります（高さが不明で判定できません）")
                    elif bottom <= h <= top:
                        rep.err("EQP-02", f"{W}: 開口 {o['id']} の中に設備があります")
        elif m["kind"] in ("ceiling", "floor", "space"):
            if m["space"] not in pg.polys:
                rep.err("REF-01", f"{W}: 空間「{m['space']}」がこのレベルにありません")
            elif m["kind"] != "space" and not pg.polys[m["space"]].buffer(0.5).contains(Point(m["at"])):
                rep.err("EQP-03", f"{W}: 位置が空間「{m['space']}」の外です")
    for s in pg.spaces.values():
        if s["kind"] == "stairs" and s["id"] in pg.polys:
            sp = s["spec"]
            if sp["to_level"] not in [x["id"] for x in t["levels"]] or sp["to_level"] == lv["id"]:
                rep.err("STR-01", f"{where} 階段 {s['id']}: to_level は同じ間取りタイプの別のレベルにしてください")
            for k in ("from", "to"):
                if not pg.polys[s["id"]].buffer(0.5).contains(Point(sp["run"][k])):
                    rep.err("STR-02", f"{where} 階段 {s['id']}: run.{k} が階段の外です")
        if s["kind"] == "stairwell":
            st = ids.get(s["spec"]["stairs"])
            if not st or st[0] != "space" or st[1]["kind"] != "stairs":
                rep.err("STR-03", f"{where} {s['id']}: spec.stairs は階段(stairs)を指してください")
            elif st[1]["spec"]["to_level"] != lv["id"]:
                rep.err("STR-03", f"{where} {s['id']}: 参照先の階段はこのレベルに上がってきません")


def check_electrical(t, where, rep: Report):
    eq = {q["id"]: q for lv in t["levels"] for q in lv.get("equipment", [])}
    eq.update({q["id"]: q for q in t.get("equipment", [])})
    circuits = {c["id"]: c for q in eq.values() if q["type"] == "distribution_board"
                for c in q.get("spec", {}).get("circuits", [])}
    nums = defaultdict(list)
    for q in eq.values():
        if q["type"] == "distribution_board":
            for c in q.get("spec", {}).get("circuits", []):
                nums[(q["id"], c["number"])].append(c["id"])
    for k, v in nums.items():
        if len(v) > 1:
            rep.err("ELE-01", f"{where} 分電盤 {k[0]}: 回路番号 {k[1]} が重複しています")
    for q in eq.values():
        if "circuit" not in q:
            continue
        c = circuits.get(q["circuit"])
        if c is None:
            rep.err("ELE-01", f"{where} 設備 {q['id']}: 回路「{q['circuit']}」がこの間取りタイプの分電盤にありません")
            continue
        v = q.get("spec", {}).get("voltage")
        if v is not None and v != c["voltage"]:
            rep.err("ELE-02", f"{where} 設備 {q['id']}: {v}V の機器が {c['voltage']}V の回路につながっています")
    controlled = defaultdict(set)
    groups = defaultdict(list)
    for q in eq.values():
        if q["type"] != "switch":
            continue
        ways = q.get("spec", {}).get("ways", 1)
        for tgt in q.get("controls", []):
            if tgt not in eq or eq[tgt]["type"] not in CONTROLLABLE:
                rep.err("ELE-03", f"{where} スイッチ {q['id']}: 操作対象「{tgt}」は同じ間取りタイプの照明・換気扇・コンセントではありません")
        if ways == 1 and "group" in q:
            rep.err("ELE-04", f"{where} スイッチ {q['id']}: 片切スイッチは組(group)に入れられません")
        if ways in (3, 4) and "group" not in q:
            rep.err("ELE-04", f"{where} スイッチ {q['id']}: 3路・4路スイッチは組(group)が必要です")
        key = q.get("group") or q["id"]
        groups[key].append(q)
        for tgt in q.get("controls", []):
            controlled[tgt].add(key)
    for g, members in groups.items():
        if len(members) == 1 and "group" not in members[0]:
            continue
        threes = [m for m in members if m.get("spec", {}).get("ways") == 3]
        if len(threes) != 2:
            rep.err("ELE-04", f"{where} スイッチの組 {g}: 3路スイッチはちょうど2つ必要です（{len(threes)}個）")
        if len({tuple(sorted(m.get("controls", []))) for m in members}) > 1:
            rep.err("ELE-04", f"{where} スイッチの組 {g}: 組の中で操作対象が食い違っています")
    for tgt, keys in controlled.items():
        if len(keys) > 1:
            rep.err("ELE-05", f"{where} 設備 {tgt}: 別々のスイッチ（組）から操作されています")


def collect_ids(doc, rep: Report):
    """id の表を作る。文書全体のスコープと、間取りタイプごと・建物の階ごとのスコープ(SPEC 3.2)。"""
    glob: dict[str, tuple[str, dict]] = {}
    scopes: dict[str, dict[str, tuple[str, dict]]] = {}

    def add(table, kind, el, where):
        i = el.get("id")
        if i is None:
            return
        if i == "exterior":
            rep.err("ID-01", f"{where}: exterior は「住戸の外」を表す語なので id には使えません")
        if i in table:
            rep.err("ID-01", f"{where}: id「{i}」が重複しています（{table[i][0]} と {kind}）")
        else:
            table[i] = (kind, el)

    def plane(table, p, where):
        for key, kind in (("edges", "edge"), ("spaces", "space"), ("openings", "opening"),
                          ("fixtures", "fixture"), ("equipment", "equipment")):
            for el in p.get(key, []):
                add(table, kind, el, where)
                if kind == "equipment":
                    for c in el.get("spec", {}).get("circuits", []):
                        add(table, "circuit", c, where)

    if "site" in doc:
        add(glob, "site", doc["site"], "文書")
        for pk in doc["site"].get("parking", []):
            add(glob, "parking", pk, "文書")
    for b in doc["buildings"]:
        add(glob, "building", b, "文書")
        for pl in b.get("roof", {}).get("planes", []):
            add(glob, "roof_plane", pl, "文書")
        for u in b["units"]:
            add(glob, "unit", u, "文書")
        for f in b.get("floors", []):
            add(glob, "building_floor", f, "文書")
            scopes[f["id"]] = {}
            plane(scopes[f["id"]], f, f"建物の階 {f['id']}")
        for t in b["unit_types"]:
            add(glob, "unit_type", t, "文書")
            sc = scopes[t["id"]] = {}
            W = f"間取りタイプ {t['id']}"
            for e in t.get("equipment", []):
                add(sc, "equipment", e, W)
            for lay in t.get("layouts", []):
                add(sc, "layout", lay, W)
                for it in lay["items"]:
                    add(sc, "layout_item", it, W)
            for lv in t["levels"]:
                add(sc, "level", lv, W)
                plane(sc, lv, W)
    return glob, scopes


def storeys(t):
    return [lv for lv in sorted(t["levels"], key=lambda x: x["order"]) if lv["kind"] == "storey"]


def storey_number(base, i):
    """最下の階が base 階のとき、i 番目(0始まり)の階の階数。0階は無い。"""
    n = base + i
    if base < 0 <= n:
        n += 1
    return n


MEZ_KINDS = {"loft", "attic_storage", "void", "stairwell"}


def check_levels(t, rep: Report, has_floors):
    lvls = sorted(t["levels"], key=lambda x: x["order"])
    if lvls and lvls[0]["kind"] != "storey":
        rep.err("MEZ-02", f"{t['id']}: 一番下(order 0)のレベルは階(storey)にしてください")
    for k, lv in enumerate(lvls):
        W = f"{t['id']}/{lv['id']}"
        if lv["kind"] == "mezzanine":
            if "elevation_mm" not in lv:
                rep.err("MEZ-02", f"{W}: 中間層には、すぐ下の階の床からの高さ elevation_mm が必要です")
            bad = [s["id"] for s in lv["spaces"] if s["kind"] not in MEZ_KINDS]
            if bad:
                rep.err("MEZ-01", f"{W}: 中間層に置けるのはロフト・小屋裏収納・吹き抜け・階段の上階側だけです（{bad}）")
            below = [x for x in lvls[:k] if x["kind"] == "storey"]
            if below and "elevation_mm" in lv:
                st = below[-1]
                pg_b, pg_m = t["geo"][st["id"]], t["geo"][lv["id"]]
                for ms in lv["spaces"]:
                    if ms["kind"] == "void" and ms["id"] in pg_m.polys:
                        under = [sid for sid, poly in pg_b.polys.items()
                                 if poly.intersection(pg_m.polys[ms["id"]]).area > 1]
                        tops = []
                        for sid in under:
                            c = pg_b.spaces[sid].get("ceiling", {})
                            tops.append(max(c["heights"].values()) if "heights" in c else c.get("height_mm", st.get("default_ceiling_height_mm")))
                        if not under or all(tp is not None and tp <= lv["elevation_mm"] for tp in tops):
                            rep.err("MEZ-04", f"{W}: 吹き抜け {ms['id']} の下に、中間層の床より高い天井の空間がありません")
                        continue
                    if ms["id"] not in pg_m.polys:
                        continue
                    for sid, poly in pg_b.polys.items():
                        if poly.intersection(pg_m.polys[ms["id"]]).area <= 1:
                            continue
                        c = pg_b.spaces[sid].get("ceiling", {})
                        top = max(c["heights"].values()) if "heights" in c else c.get("height_mm", st.get("default_ceiling_height_mm"))
                        if top is not None and top > lv["elevation_mm"]:
                            rep.err("MEZ-03", f"{W}: {ms['id']} の下の {sid} の天井({top}mm)が中間層の床({lv['elevation_mm']}mm)より高くなっています")
        elif has_floors and "elevation_mm" in lv:
            rep.err("BLD-05", f"{W}: 建物の階を書いた文書では、階の高さは建物の階から決まるので書けません")


def unit_footprints(b, t_geo, u, floors_by_id, floors_by_num):
    """配置した住戸の、建物の階ごとの空間の多角形(建物座標)。"""
    out = []
    pl = u["placement"]
    base = floors_by_id[pl["floor"]]["number"]
    t = t_geo[u["type"]]
    for i, lv in enumerate(storeys(t)):
        num = storey_number(base, i)
        pg = t["geo"][lv["id"]]
        for sid, poly in pg.polys.items():
            pts = [geom.transform(p, u["mirror"], pl["rotation_deg"], pl["origin"]) for p in poly.exterior.coords]
            out.append((num, lv["id"], sid, Polygon(pts)))
    return out


def validate(doc) -> Report:
    rep = Report()
    v = jsonschema.Draft202012Validator(ROOT_SCHEMA, registry=REGISTRY)
    for e in sorted(v.iter_errors(doc), key=lambda e: list(e.absolute_path)):
        rep.err("SCH-01", f"{'/'.join(str(p) for p in e.absolute_path)}: {e.message[:200]}")
    if rep.errors:
        return rep
    ids, scopes = collect_ids(doc, rep)

    def need(ref, kind, where):
        if ref not in ids:
            rep.err("REF-01", f"{where}: 「{ref}」が見つかりません")
        elif ids[ref][0] != kind:
            rep.err("REF-02", f"{where}: 「{ref}」は {ids[ref][0]} で、{kind} ではありません")

    for b in doc["buildings"]:
        B = b["id"]
        has_floors = "floors" in b
        floors_by_id = {f["id"]: f for f in b.get("floors", [])}
        floors_by_num = {}
        for f in b.get("floors", []):
            if f["number"] in floors_by_num:
                rep.err("BLD-07", f"{B}: 建物の階 {f['number']} が重複しています")
            floors_by_num[f["number"]] = f
            pg = PlaneGeo(f)
            check_plane(pg, f"{B}/{f['id']}", rep, {"common", "outdoor"}, building_floor=True)
            f["geo"] = pg
        t_geo = {}
        for t in b["unit_types"]:
            orders = sorted(lv["order"] for lv in t["levels"])
            if orders != list(range(len(orders))):
                rep.err("UNT-01", f"{t['id']}: levels の order は 0 から連番にしてください")
            for q in t.get("equipment", []):
                if q["mount"]["kind"] != "unit":
                    rep.err("EQP-06", f"{t['id']} 設備 {q['id']}: unit_type.equipment は mount: unit だけです")
            t["geo"] = {}
            for lv in t["levels"]:
                W = f"{t['id']}/{lv['id']}"
                pg = PlaneGeo(lv)
                check_plane(pg, W, rep, {"habitable", "kitchen", "service", "storage", "wet", "circulation",
                                         "special", "outdoor"})
                check_unit_level(pg, lv, t, W, rep, scopes[t["id"]])
                t["geo"][lv["id"]] = pg
                if not has_floors and lv["kind"] == "storey":
                    for e in lv["edges"]:
                        if (e["kind"] == "wall" and None in pg.neighbors(e["id"]) and e["id"] not in pg.hole_edges
                                and any(pg.neighbors(e["id"])) and "beyond" not in e.get("wall", {})):
                            rep.warn("EDG-02", f"{W} 辺 {e['id']}: 片側に空間が無い壁の先（wall.beyond）が不明です")
                if has_floors:
                    for e in lv["edges"]:
                        if "beyond" in e.get("wall", {}):
                            rep.err("BLD-04", f"{W} 辺 {e['id']}: 建物の階を書いた文書では beyond は計算で出すので書けません")
            check_levels(t, rep, has_floors)
            check_electrical(t, t["id"], rep)
            for lay in t.get("layouts", []):
                for it in lay["items"]:
                    pg = t["geo"].get(it["level"])
                    if pg is None:
                        rep.err("LAY-01", f"{t['id']} 家具 {it['id']}: レベル「{it['level']}」がありません")
                    elif it["space"] not in pg.polys:
                        rep.err("LAY-01", f"{t['id']} 家具 {it['id']}: 空間「{it['space']}」がそのレベルにありません")
                    elif not pg.polys[it["space"]].buffer(0.5).contains(footprint(it)):
                        rep.err("LAY-01", f"{t['id']} 家具 {it['id']}: 空間からはみ出しています")
            t_geo[t["id"]] = t
        # 住戸と配置
        placed = []
        nums_ = defaultdict(list)
        for u in b["units"]:
            if "room_number" in u:
                nums_[u["room_number"]].append(u["id"])
        for k, v in nums_.items():
            if len(v) > 1:
                rep.err("UNT-02", f"{B}: 部屋番号「{k}」が重複しています（{v}）")
        if "total_units" in b and b["total_units"] < len(b["units"]):
            rep.err("BLD-09", f"{B}: total_units({b['total_units']})が書いた住戸の数({len(b['units'])})より少なくなっています")
        lo, hi = -b.get("floors_below", 0), b["floors_above"]
        for f in b.get("floors", []):
            if not (lo <= f["number"] <= hi):
                rep.err("BLD-10", f"{B}: 建物の階 {f['number']} が floors_above/floors_below の範囲外です")
        for u in b["units"]:
            if "placement" not in u and u["type"] in t_geo:
                n_st = len(storeys(t_geo[u["type"]]))
                top_ = storey_number(u["floor"], n_st - 1)
                if not (lo <= u["floor"] and top_ <= hi):
                    rep.err("UNT-03", f"住戸 {u['id']}: {u['floor']}階から{n_st}階分が、建物の階数の範囲を超えています")
        for u in b["units"]:
            need(u["type"], "unit_type", f"住戸 {u['id']}.type")
            if has_floors and "placement" not in u:
                rep.err("BLD-01", f"住戸 {u['id']}: 建物の階を書いた建物では、すべての住戸に placement が必要です")
            if not has_floors and "placement" in u:
                rep.err("BLD-01", f"住戸 {u['id']}: placement を書くには建物の階(floors)が必要です")
            if has_floors and "placement" in u and u["type"] in t_geo:
                if u["placement"]["floor"] not in floors_by_id:
                    rep.err("REF-01", f"住戸 {u['id']}.placement.floor: 「{u['placement']['floor']}」がありません")
                    continue
                for num, lid, sid, poly in unit_footprints(b, t_geo, u, floors_by_id, floors_by_num):
                    if num not in floors_by_num:
                        rep.err("BLD-02", f"住戸 {u['id']} のレベル {lid} を置く建物の {num} 階がありません")
                        continue
                    placed.append((num, u["id"], sid, poly))
                    fg = floors_by_num[num]["geo"]
                    for csid, cpoly in fg.polys.items():
                        if poly.intersection(cpoly).area > 1:
                            rep.err("BLD-03", f"住戸 {u['id']} の {sid} が建物の {num} 階の {csid} と重なっています")
        from shapely.ops import unary_union
        for num, f in floors_by_num.items():
            cover = unary_union([p for n, _, _, p in placed if n == num]) if placed else Polygon()
            fg = f["geo"]
            for eid in fg.open_edges:
                empty = "left" if "left" not in fg.side[eid] else "right"
                p, q = fg.ends(eid)
                L = fg.length(eid)
                for t_ in (0.1, 0.5, 0.9):
                    pt, (tx, ty) = geom.point_along(p, q, fg.sag(eid), L * t_)
                    nx, ny = (-ty, tx) if empty == "left" else (ty, -tx)
                    if not cover.buffer(0.5).contains(Point(pt[0] + nx * 2, pt[1] + ny * 2)):
                        rep.err("BLD-08", f"{B}/{f['id']} 辺 {eid}: 仮想境界の空間の無い側が住戸で覆われていません")
                        break
        for i, (n1, u1, s1, p1) in enumerate(placed):
            for n2, u2, s2, p2 in placed[i + 1:]:
                if n1 == n2 and u1 != u2 and p1.intersection(p2).area > 1:
                    rep.err("BLD-03", f"住戸 {u1} の {s1} と住戸 {u2} の {s2} が {n1} 階で重なっています")
        # 屋根
        roof = b.get("roof")
        if roof and not has_floors and len(b["units"]) != 1:
            rep.err("ROOF-03", f"{B}: 建物の階が無い建物に屋根を書けるのは、住戸が1つのときだけです（屋根の座標がどの住戸の座標か決まらないため）")
        if roof:
            RN = {k: tuple(v) for k, v in roof["nodes"].items()}
            polys = {}
            for pl in roof["planes"]:
                if any(n not in RN for n in pl["boundary"]):
                    rep.err("REF-03", f"{B} 屋根 {pl['id']}: 存在しないノードがあります")
                    continue
                if set(pl["heights"]) != set(pl["boundary"]):
                    rep.err("ROOF-01", f"{B} 屋根 {pl['id']}: 高さは境界のすべてのノードに、それだけを書いてください")
                    continue
                if not geom.coplanar([(*RN[n], pl["heights"][n]) for n in pl["boundary"]]):
                    rep.err("ROOF-01", f"{B} 屋根 {pl['id']}: 高さが1つの平面になっていません")
                poly = Polygon([RN[n] for n in pl["boundary"]])
                if not poly.is_valid:
                    rep.err("ROOF-02", f"{B} 屋根 {pl['id']}: 形が自己交差しています")
                polys[pl["id"]] = poly
            ks = sorted(polys)
            for i, a in enumerate(ks):
                for c in ks[i + 1:]:
                    if polys[a].intersection(polys[c]).area > 1:
                        rep.err("ROOF-02", f"{B} 屋根 {a} と {c} が平面で重なっています")
    fids = defaultdict(list)
    for b in doc["buildings"]:
        for el in [b] + b["units"]:
            if "fudosan_id" in el.get("external_ids", {}):
                fids[el["external_ids"]["fudosan_id"]].append(el["id"])
    for k, v in fids.items():
        if len(v) > 1:
            rep.err("EXT-01", f"不動産ID {k} が複数の要素に付いています（{v}）")
    site = doc.get("site", {})
    if "boundary" in site:
        spoly = Polygon(site["boundary"])
        if not spoly.is_valid:
            rep.err("SITE-03", "敷地の形が自己交差しています")
        for pk in site.get("parking", []):
            if "boundary" in pk and not spoly.buffer(0.5).contains(Polygon(pk["boundary"])):
                rep.err("SITE-03", f"駐車場 {pk['id']} が敷地からはみ出しています")
        for b in doc["buildings"]:
            if "placement" not in b:
                continue
            polys = []
            if "floors" in b:
                for f in b["floors"]:
                    polys += list(f["geo"].polys.values())
                for u in b["units"]:
                    if "placement" in u:
                        t = next(x for x in b["unit_types"] if x["id"] == u["type"])
                        for lv in storeys(t):
                            pl = u["placement"]
                            polys += [Polygon([geom.transform(p_, u["mirror"], pl["rotation_deg"], pl["origin"])
                                               for p_ in poly.exterior.coords]) for poly in t["geo"][lv["id"]].polys.values()]
            elif len(b["units"]) == 1:
                t = next(x for x in b["unit_types"] if x["id"] == b["units"][0]["type"])
                for lv in storeys(t):
                    polys += [Polygon([geom.transform(p_, b["units"][0]["mirror"], 0) for p_ in poly.exterior.coords])
                              for poly in t["geo"][lv["id"]].polys.values()]
            bp = b["placement"]
            for poly in polys:
                moved = Polygon([geom.transform(p_, False, bp["rotation_deg"], bp["origin"]) for p_ in poly.exterior.coords])
                if not spoly.buffer(0.5).contains(moved):
                    rep.err("SITE-04", f"建物 {b['id']} が敷地からはみ出しています")
                    break
    for i, rd in enumerate(site.get("roads", [])):
        if "boundary" not in site:
            rep.err("SITE-01", "site.roads を書くには site.boundary(敷地の形)が必要です")
            break
        if rd["boundary_edge"] >= len(site["boundary"]):
            rep.err("SITE-01", f"site.roads[{i}]: boundary_edge {rd['boundary_edge']} は敷地の辺の数({len(site['boundary'])})を超えています")
    if any("placement" in b for b in doc["buildings"]) and "site" not in doc:
        rep.err("SITE-02", "建物の placement(敷地上の位置)を書くには site が必要です")
    if "listing" in doc:
        tg = doc["listing"]["target"]
        need(tg["ref"], tg["kind"], "listing.target")
    return rep


def main():
    bad = 0
    for path in sys.argv[1:]:
        doc = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
        rep = validate(doc)
        print(f"■ {path}: エラー {len(rep.errors)} / 警告 {len(rep.items) - len(rep.errors)}")
        for sev, code, msg in rep.items:
            print(f"  {'✗' if sev == 'error' else '!'} {code} {msg}")
        bad += bool(rep.errors)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
