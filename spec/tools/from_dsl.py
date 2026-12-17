#!/usr/bin/env python3
"""旧 .madori(独自書式) → madori 1.0(YAML) への移行ツール。

旧書式で暗黙だった情報は推測で埋めず、「不明(省略)」にしたうえで移行レポートに一覧を出す。
  python3 from_dsl.py old.madori out.yaml
"""
from __future__ import annotations

import math
import re
import sys
from collections import defaultdict
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import madori as old  # noqa: E402

SPACE = {"洋室": "western", "和室": "japanese", "LDK": "ldk", "LD": "ld", "DK": "dk", "L": "l", "D": "d",
         "K": "k", "納戸": "service_room", "S": "service_room", "サービスルーム": "service_room",
         "CL": "closet", "WIC": "walk_in_closet", "SIC": "shoe_closet", "WTC": "walk_through_closet",
         "パントリー": "pantry", "押入": "oshiire", "物入": "storeroom", "収納": "storeroom",
         "浴室": "bathroom", "洗面": "washroom", "洗面所": "washroom", "トイレ": "toilet", "ランドリー": "laundry",
         "玄関": "entrance", "廊下": "hallway", "ホール": "hall", "階段": "stairs",
         "バルコニー": "balcony", "ルーフバルコニー": "roof_balcony", "テラス": "terrace", "専用庭": "private_garden",
         "ポーチ": "porch", "ウッドデッキ": "wood_deck"}
FIXTURE = {"便器": "toilet", "浴槽": "bathtub", "洗面台": "vanity", "流し": "sink", "コンロ": "cooktop",
           "冷蔵庫": "refrigerator_space", "洗濯機": "washer_space"}
FRONT = {"N": 270, "E": 180, "S": 90, "W": 0}   # 旧: 背の向き(図面) → 新: 正面の向き(+x から反時計回り)
STORAGE = {"closet", "walk_in_closet", "shoe_closet", "walk_through_closet", "pantry", "oshiire", "storeroom"}


def rnd(v: float) -> int:
    return int(math.floor(v + 0.5))


class Migrator:
    def __init__(self, plan: old.Plan, src: str):
        self.p = plan
        self.src = src
        self.U = plan.unit * 1000
        self.notes: list[str] = []      # 移行レポート
        self.space_id: dict[int, str] = {}
        self.used: set[str] = set()

    def note(self, line, msg):
        self.notes.append(f"{line}行目: {msg}" if line else msg)

    def xy(self, x, y):
        return [rnd(x * self.U), rnd(-y * self.U)]   # 旧は y が下向き、新は y が上向き

    def uid(self, base):
        i, cand = 1, base
        while cand in self.used:
            i += 1
            cand = f"{base}_{i}"
        self.used.add(cand)
        return cand

    # ------------------------------------------------------------ 幾何
    def level(self, fl: str, order: int, lid: str, level_ids: dict):
        p = self.p
        rooms = [r for r in p.rooms if r.floor == fl and r.poly]
        coords: dict[tuple, str] = {}
        for r in rooms:
            for x, y in r.poly:
                coords.setdefault(tuple(self.xy(x, y)), "")
        for i, c in enumerate(sorted(coords, key=lambda c: (-c[1], c[0])), 1):
            coords[c] = f"n{i:02d}"
        nodes = {v: list(k) for k, v in sorted(coords.items(), key=lambda kv: kv[1])}

        def on_seg(c, a, b):
            return (min(a[0], b[0]) <= c[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= c[1] <= max(a[1], b[1])
                    and (b[0] - a[0]) * (c[1] - a[1]) == (b[1] - a[1]) * (c[0] - a[0]) and c not in (a, b))

        spaces, rings = [], {}
        for r in rooms:
            ring = []
            pts = [tuple(self.xy(x, y)) for x, y in r.poly]
            for a, b in zip(pts, pts[1:] + pts[:1]):
                ring.append(coords[a])
                mids = sorted((c for c in coords if on_seg(c, a, b)), key=lambda c: abs(c[0] - a[0]) + abs(c[1] - a[1]))
                ring += [coords[c] for c in mids]
            kind = SPACE.get(r.kind)
            if kind is None:
                self.note(r.line, f"種別「{r.kind}」に対応する空間の種類がないため storeroom にしました")
                kind = "storeroom"
            if kind in ("western", "japanese") and old.DARK_TAGS & set(r.props.flags):
                kind = "service_room"
                self.note(r.line, f"「{r.name}」は[採光なし]なので種類を service_room(納戸)にしました")
            if kind == "stairs" and r.stair and r.stair[1] == "下":
                kind = "stairwell"
            suffix = re.sub(r"[^a-z0-9]", "", r.name[-1:].lower()) if r.name[-1:].isascii() and r.name != r.kind else ""
            sid = self.uid(f"{kind}_{suffix}" if suffix else kind)
            self.space_id[id(r)] = sid
            rings[sid] = (r, ring)
            sp = {"id": sid, "kind": kind, "name": r.name, "boundary": ring}
            spec = {}
            for f in r.props.flags:
                if f in old.DARK_TAGS or f == "ラベルなし":
                    continue
                if f == "ハンガーパイプ" and kind in STORAGE:
                    spec["hanger_pipe"] = True
                elif f == "枕棚" and kind in STORAGE:
                    spec["pillow_shelf"] = True
                elif f == "隔て板":
                    spec["partition_board"] = True
                else:
                    self.note(r.line, f"「{r.name}」のフラグ「{f}」は規格に置き場所がないため移行していません"
                              + ("（下駄箱なら器具 shoe_cabinet として位置付きで入力してください）" if f == "SIC" else ""))
            for k, v in r.props.attrs.items():
                if k == "床":
                    sp["floor_finish"] = {"フローリング": "flooring", "畳": "tatami"}.get(v, "other")
                elif k == "天井":
                    sp["ceiling"] = {"height_mm": rnd(old.to_mm(v))}
                elif k == "サイズ" and kind == "bathroom":
                    spec["unit_bath_size"] = v
                elif k == "奥行":
                    self.note(r.line, f"「{r.name}」の奥行:{v} は形から計算できる値なので移行していません"
                              "（形の奥行と食い違う場合は座標を直してください）")
                elif k not in ("上", "下"):
                    self.note(r.line, f"「{r.name}」の属性「{k}:{v}」は規格に置き場所がないため移行していません")
            if kind in ("stairs", "stairwell") and r.stair:
                d, word = r.stair
                lvls = list(level_ids)
                i = lvls.index(fl)
                target = lvls[i + 1] if word == "上" else lvls[i - 1]
                if word == "下":
                    # 上階側: 下の階の階段を参照する。階段本体は下の階で定義される
                    sp["spec"] = {"stairs": f"@stairs:{target}"}
                else:
                    x0, y0, x1, y1 = r.bbox
                    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
                    ends = {"N": ((cx, y1), (cx, y0)), "S": ((cx, y0), (cx, y1)),
                            "W": ((x1, cy), (x0, cy)), "E": ((x0, cy), (x1, cy))}[d]
                    spec = {"to_level": level_ids[target],
                            "run": {"from": self.xy(*ends[0]), "to": self.xy(*ends[1])}}
                    self.note(r.line, "階段の段数と形状は旧書式に無いため省略しました（不明）")
            if spec and "spec" not in sp:
                sp["spec"] = spec
            spaces.append(sp)

        # 辺: 境界の隣り合うノードの組ごとに1本。from はx(同じならy)の小さい方
        pair_spaces = defaultdict(list)
        for sid, (r, ring) in rings.items():
            for a, b in zip(ring, ring[1:] + ring[:1]):
                pair_spaces[frozenset((a, b))].append(sid)
        edge_of: dict[frozenset, dict] = {}
        edges = []
        for i, (key, sids) in enumerate(sorted(pair_spaces.items(), key=lambda kv: sorted(kv[0])), 1):
            a, b = sorted(key, key=lambda n: (nodes[n][0], nodes[n][1]))
            e = {"id": f"{lid}_e{i:02d}", "from": a, "to": b}
            indoor = [s for s in sids if rings[s][0].kind not in old.OUTDOOR]
            if indoor:
                e["kind"] = "wall"
            else:
                e["kind"] = "railing" if len(sids) == 1 else "virtual"
            e["_spaces"] = sids
            edge_of[key] = e
            edges.append(e)
        self.note(None, f"{fl or '平面'}: 壁の厚さと、片側に空間がない壁の先(屋外・共用部・他住戸)は旧書式に無いため省略しました（不明）")
        return nodes, edges, edge_of, spaces, rings

    def edges_on(self, edges, nodes, o, c_new, lo, hi):
        """旧の線(向き o, 座標 c)上で区間 [lo,hi](新座標)に重なる辺。"""
        out = []
        for e in edges:
            (x1, y1), (x2, y2) = nodes[e["from"]], nodes[e["to"]]
            if o == "h" and y1 == y2 == c_new:
                a, b = x1, x2
            elif o == "v" and x1 == x2 == c_new:
                a, b = y1, y2
            else:
                continue
            ov = (max(a, lo), min(b, hi))
            if ov[1] > ov[0]:
                out.append((e, a, b, ov))
        return out

    def line_new(self, o, c, a, b):
        if o == "h":
            return rnd(-c * self.U), sorted((rnd(a * self.U), rnd(b * self.U)))
        return rnd(c * self.U), sorted((rnd(-a * self.U), rnd(-b * self.U)))

    # ------------------------------------------------------------ 変換本体
    def run(self) -> dict:
        p, meta = self.p, self.p.meta
        floors = [f for f in p.floors if any(r.floor == f and r.poly for r in p.rooms)]
        level_ids = {f: f"f{i + 1}" if f else "f1" for i, f in enumerate(floors)}
        self.used |= set(level_ids.values())
        levels = []
        default_ceiling = rnd(old.to_mm(meta["天井高"])) if "天井高" in meta else None
        all_edges, all_nodes = {}, {}
        for order, fl in enumerate(floors):
            lid = level_ids[fl]
            nodes, edges, edge_of, spaces, rings = self.level(fl, order, lid, level_ids)
            all_edges[fl], all_nodes[fl] = edges, nodes
            lv = {"id": lid, "name": fl or "1F", "kind": "storey", "order": order}
            if default_ceiling:
                lv["default_ceiling_height_mm"] = default_ceiling
            lv.update({"nodes": nodes, "edges": edges, "spaces": spaces,
                       "openings": [], "fixtures": [], "equipment": []})
            self.openings(fl, lv, nodes, edges)
            self.fixtures(fl, lv)
            self.equipment(fl, lv, nodes, edges)
            for e in edges:
                e.pop("_spaces", None)
            for k in ("openings", "fixtures", "equipment"):
                if not lv[k]:
                    del lv[k]
            levels.append(lv)
        # 上階側の階段の参照を解決
        for lv in levels:
            for s in lv["spaces"]:
                if s["kind"] == "stairwell":
                    tgt = s["spec"]["stairs"].split(":")[1]
                    st = next(x for l2 in levels if l2["id"] == level_ids[tgt] for x in l2["spaces"] if x["kind"] == "stairs")
                    s["spec"]["stairs"] = st["id"]

        if getattr(self, "window_style_missing", False):
            self.note(None, "窓の形式(引違い・FIXなど)は旧書式に無いため、すべて省略しました（不明）")
        doc = {"madori": "1.0"}
        listing, building, site, unit = self.header(meta, floors)
        if listing:
            doc["listing"] = listing
        if site:
            doc["site"] = site
        building["unit_types"] = [{"id": "type_a", "name": "標準", "levels": levels}]
        building["units"] = [unit]
        doc["buildings"] = [building]
        return doc

    def opening_into(self, o, e, named, flip):
        others = [s for s in e["_spaces"] if s != named]
        if not flip:
            return named
        return others[0] if others else "exterior"

    def openings(self, fl, lv, nodes, edges):
        for o in self.p.openings:
            if o.floor != fl:
                continue
            ori, c, a, b = o.seg
            c_new, (lo, hi) = self.line_new(ori, c, a, b)
            hits = self.edges_on(edges, nodes, ori, c_new, lo, hi)
            named = self.space_id[id(o.room)]
            if o.kind == "開口":
                for e, ea, eb, (s0, s1) in hits:
                    if s0 == ea and s1 == eb and len(e["_spaces"]) == 2:
                        e["kind"] = "virtual"
                        e.pop("wall", None)
                    else:
                        lv["openings"].append({"id": self.uid(f"{lv['id']}_o"), "edge": e["id"], "kind": "passage",
                                               "offset_mm": s0 - ea, "width_mm": s1 - s0})
                continue
            if len(hits) != 1:
                self.note(o.line, f"{o.kind}が辺の継ぎ目をまたいでいるため移行できません")
                continue
            e, ea, eb, (s0, s1) = hits[0]
            item = {"id": self.uid(f"{lv['id']}_o"), "edge": e["id"],
                    "kind": {"ドア": "door", "引戸": "sliding_door", "折れ戸": "folding_door", "窓": "window"}[o.kind],
                    "offset_mm": s0 - ea, "width_mm": s1 - s0}
            if (h := o.props.mm("高さ")) is not None:
                item["height_mm"] = rnd(h)
            flip = "外開き" in o.props.flags or "外" in o.props.flags
            if o.kind == "ドア":
                hinge_low = (ori == "h") != ("逆" in o.props.flags)   # 旧の吊元は旧座標の小さい側
                into = self.opening_into(o, e, named, flip)
                role = "entrance" if o.room.kind == "玄関" and len(e["_spaces"]) == 1 else "interior"
                item["door"] = {"leaf": "single", "into": into, "hinge": "from" if hinge_low else "to", "role": role}
            elif o.kind == "引戸":
                item["sliding_door"] = {"style": "double"}
                self.note(o.line, "引戸の形式は旧書式で区別していなかったため、図の描き方どおり引違い(double)としました")
            elif o.kind == "折れ戸":
                item["folding_door"] = {"into": self.opening_into(o, e, named, flip)}
            else:
                w = {}
                if (sill := o.props.mm("床から")) is not None:
                    w["sill_mm"] = rnd(sill)
                item["window"] = w
                self.window_style_missing = True
                if not w:
                    self.note(o.line, "窓の床からの高さが無いため省略しました（不明）")
            for f in o.props.flags:
                if f not in ("外開き", "外", "逆"):
                    self.note(o.line, f"建具のフラグ「{f}」は移行していません")
            lv["openings"].append(item)

    def fixtures(self, fl, lv):
        for f in self.p.fixtures:
            if f.floor != fl:
                continue
            x, y, w, h = f.rect
            kind = FIXTURE.get(f.kind)
            if kind is None:
                self.note(f.line, f"器具「{f.kind}」に対応する種類がないため移行していません")
                continue
            host = next((r for r in self.p.rooms if r.floor == fl and r.poly
                         and old.pip(x + w / 2, y + h / 2, r.poly)), None)
            width, depth = (w, h) if f.back in "NS" else (h, w)
            item = {"id": self.uid(f"{lv['id']}_{kind}"), "kind": kind, "space": self.space_id[id(host)],
                    "center": self.xy(x + w / 2, y + h / 2),
                    "size": {"width_mm": rnd(width * self.U), "depth_mm": rnd(depth * self.U)},
                    "front_deg": FRONT[f.back]}
            spec = {}
            for fl_ in f.props.flags:
                if kind == "cooktop" and (m := re.fullmatch(r"(\d+)口", fl_)):
                    spec["burners"] = int(m[1])
                elif kind == "cooktop" and fl_ in ("ガス", "IH"):
                    spec["fuel"] = {"ガス": "gas", "IH": "ih"}[fl_]
                else:
                    self.note(f.line, f"器具のフラグ「{fl_}」は移行していません")
            for k, v in f.props.attrs.items():
                if k == "背":
                    continue
                if k == "防水パン" and kind == "washer_space":
                    spec["pan"] = True
                    self.note(f.line, f"防水パンの寸法 {v} は器具の size で表すため、size と食い違う分は移行していません")
                else:
                    self.note(f.line, f"器具の属性「{k}:{v}」は移行していません")
            if spec:
                item["spec"] = spec
            item["_old_room"] = host
            lv["fixtures"].append(item)

    def equipment(self, fl, lv, nodes, edges):
        DEF_H = {}
        for e in self.p.equips:
            if e.floor != fl:
                continue
            fl_set, at = set(e.props.flags), e.props.attrs
            st = {"付帯": None, "設置可": "ready", "残置": "left_behind", "オプション": "optional",
                  "共用": "shared", "なし": "absent"}[e.props.state]
            spec, typ = {}, None
            used = set()

            def flag(*names):
                hit = fl_set & set(names)
                used.update(hit)
                return bool(hit)

            t = e.type
            room_sid = self.space_id.get(id(e.room)) if e.room else None
            # 他の要素の性質として移すもの
            if t in ("温水洗浄便座", "追い焚き") or (t == "給湯リモコン" and flag("追焚", "追い焚き")):
                target = {"温水洗浄便座": ("toilet", "warm_water_washing")}.get(t, ("bathtub", "reheating"))
                fx = next((x for x in lv["fixtures"] if x["kind"] == target[0] and x["space"] == room_sid), None)
                if fx:
                    fx.setdefault("spec", {})[target[1]] = True
                    self.note(e.line, f"「{t}」は器具 {fx['id']} の spec.{target[1]} として移しました")
                else:
                    self.note(e.line, f"「{t}」を移す器具({target[0]})が同じ部屋に無いため移行していません")
                if t != "給湯リモコン":
                    continue
            if t == "コンセント":
                typ = "outlet"
                spec["gangs"] = old.kuchi(e)
                used.update(f for f in fl_set if re.fullmatch(r"\d+口", f))
                g = [x for x in ("EET", "ET", "E") if flag(x)]
                spec["grounding"] = g[0].lower() if g else "none"
                if flag("WP", "防雨"):
                    spec["waterproof"] = True
                if flag("USB"):
                    spec["usb"] = True
                for f in list(fl_set):
                    if m := re.fullmatch(r"(\d+)V", f):
                        spec["voltage"] = int(m[1]); used.add(f)
                    if m := re.fullmatch(r"(\d+)A", f):
                        spec["ampere"] = int(m[1]); used.add(f)
            elif t == "スイッチ":
                typ = "switch"
                spec["ways"] = 3 if flag("3") else 4 if flag("4") else 1
            elif t == "分電盤":
                typ = "distribution_board"
                for f in list(fl_set):
                    if m := re.fullmatch(r"(\d+)A", f):
                        spec["contract_ampere"] = int(m[1]); used.add(f)
            elif t == "照明":
                typ = "light"
                for f, k in (("シーリング", "ceiling_light"), ("DL", "downlight"), ("ペンダント", "pendant"), ("ブラケット", "bracket")):
                    if flag(f):
                        spec["kind"] = k
            elif t == "光コンセント":
                typ = "optical_outlet"
            elif t == "電話":
                typ = "telephone_outlet"
            elif t == "TV":
                typ = "tv_outlet"
                bands = [b for f, b in (("BS", "bs"), ("CS", "cs"), ("CATV", "catv")) if flag(f)]
                if bands:
                    spec["bands"] = bands
                    self.note(e.line, "TV端子の地デジ対応は旧書式に無いため、bands には書いたものだけを入れました")
            elif t == "LAN":
                typ = "lan_outlet"
            elif t == "エアコン":
                typ = "aircon"
                if "能力" in at:
                    spec["capacity_kw"] = float(re.match(r"[\d.]+", at["能力"])[0])
                if "畳数" in at:
                    spec["rated_room_jo"] = int(re.match(r"\d+", at["畳数"])[0])
                if "幅" in at:
                    spec["width_mm"] = rnd(old.to_mm(at["幅"]))
            elif t == "室外機":
                typ = "outdoor_unit"
            elif t == "換気扇":
                typ = "ventilation_fan"
            elif t == "床暖房":
                typ = "floor_heating"
            elif t == "浴室乾燥機":
                typ = "bathroom_dryer"
            elif t == "ストーブ":
                typ = "heater"
                for f, k in (("FF", "ff"), ("薪", "wood_stove"), ("ペレット", "pellet_stove")):
                    if flag(f):
                        spec["kind"] = k
                if flag("灯油"):
                    spec["fuel"] = "kerosene"
                if "幅" in at:
                    spec["width_mm"] = rnd(old.to_mm(at["幅"]))
            elif t == "給湯リモコン":
                typ = "water_heater_remote"
            elif t == "食洗機":
                typ = "dishwasher"
            elif t == "浄水器":
                typ = "water_purifier"
            elif t == "水栓":
                typ = "faucet"
                if flag("屋外"):
                    self.note(e.line, "水栓の「屋外」は取付先の空間(屋外)から分かるので書いていません")
            elif t == "火災警報器":
                typ = "fire_alarm"
                spec["sensor"] = "heat" if flag("熱") else "smoke"
            elif t == "インターホン":
                typ = "intercom"
                if flag("TVモニター"):
                    spec["tv_monitor"] = True
                if flag("録画"):
                    spec["recording"] = True
            elif t == "物干し":
                typ = "drying_rack"
            if typ is None:
                self.note(e.line, f"設備「{t}」に対応する種類がないため移行していません")
                continue
            for f in fl_set - used:
                self.note(e.line, f"設備「{t}」のフラグ「{f}」は移行していません")
            for k, v in at.items():
                if k not in ("高さ", "能力", "畳数", "幅", "状態"):
                    self.note(e.line, f"設備「{t}」の属性「{k}:{v}」は移行していません")

            item = {"id": self.uid(f"{lv['id']}_{typ}"), "type": typ}
            if e.seg:
                o, c, a = e.seg
                c_new, (lo, _) = self.line_new(o, c, a, a)
                hit = [(ed, ea) for ed, ea, eb, _ in self.edges_on(edges, nodes, o, c_new, lo - 1, lo + 1)]
                ed, ea = hit[0]
                m = {"kind": "wall", "edge": ed["id"], "face": room_sid, "offset_mm": lo - ea}
                if (h := e.props.mm("高さ")) is not None:
                    m["height_mm"] = rnd(h)
            elif e.pos and room_sid:
                ceil = typ in ("light", "fire_alarm", "ventilation_fan", "bathroom_dryer")
                m = {"kind": "ceiling" if ceil else "floor", "space": room_sid, "at": self.xy(*e.pos)}
                if e.center:
                    self.note(e.line, "「中央」は旧ツールの配置計算で決まった座標を、そのまま数値で書き出しました")
            else:
                m = {"kind": "space", "space": room_sid}
            item["mount"] = m
            if st:
                item["status"] = st
            if e.props.count != 1:
                item["quantity"] = e.props.count
            if spec:
                item["spec"] = spec
            lv["equipment"].append(item)
        for fx in lv["fixtures"]:
            fx.pop("_old_room", None)

    # ------------------------------------------------------------ 物件情報
    def header(self, meta, floors):
        kind_txt = meta.get("種別", "")
        house = "戸建" in kind_txt
        bkind = "detached" if house else "apartment" if "アパート" in kind_txt else "mansion"
        listing = {"title": meta.get("物件名", "")}
        listing["target"] = {"kind": "building" if house else "unit", "ref": "bldg" if house else "unit_1"}
        if "賃料" in meta:
            listing["transaction"] = "rent"
            rent = {"rent_yen": int(old.parse_yen(meta["賃料"]))}
            if "管理費" in meta:
                rent["management_fee_yen"] = int(old.parse_yen(meta["管理費"]))
            listing["rent"] = rent
            self.note(None, "敷金・礼金・更新料・契約形態は旧書式に無いため省略しました（不明。0円という意味ではありません）")
        else:
            listing["transaction"] = "sale"
            sale = {"price_yen": int(old.parse_yen(meta["価格"])),
                    "condition": "new" if "新築" in kind_txt else "used"}
            listing["sale"] = sale
            self.note(None, "価格の税込・税別は旧書式に無いため省略しました（不明）")
        if "所在地" in meta:
            m = re.match(r"(.+?[都道府県])(.+?[市区町村])(.*)", meta["所在地"])
            if m and m[1] in ("北海道",) or (m and m[1].endswith(("都", "道", "府", "県"))):
                listing["address"] = {"prefecture": m[1], "municipality": m[2], **({"town": m[3]} if m[3] else {})}
            if m and m[1] not in old.__dict__.get("PREFS", []):
                pass
            if m and "〇" in m[0]:
                self.note(None, "所在地が伏せ字のため、都道府県を特定できず移行していません")
                listing.pop("address", None)
        if "交通" in meta:
            m = re.search(r"「(.+?)」駅\s*徒歩\s*(\d+)\s*分", meta["交通"])
            if m:
                listing["access"] = [{"station": m[1], "walk_min": int(m[2])}]
                self.note(None, "交通の路線名は旧書式に無いため省略しました")
        features = [f.strip() for k in ("設備", "特徴") for f in re.split(r"[,、/]", meta.get(k, "")) if f.strip()]

        building = {"id": "bldg", "kind": bkind}
        st = meta.get("構造", "")
        building["structure"] = ("rc" if "RC" in st else "src" if "SRC" in st else "w" if "木造" in st
                                 else "lgs" if "軽量" in st else "s" if "鉄骨" in st else "other")
        floors_above = None
        if m := re.search(r"(\d+)\s*階建", meta.get("所在階", "") + st):
            floors_above = int(m[1])
        if house:
            floors_above = floors_above or len(floors)
        if floors_above is None:
            raise SystemExit("建物の階数(所在階の「○階建」か構造の「○階建」)が無いため移行できません")
        building["floors_above"] = floors_above
        if m := re.search(r"(\d{4})\D+(\d{1,2})", meta.get("築年月", "")):
            building["built"] = f"{int(m[1]):04d}-{int(m[2]):02d}"
        unit = {"id": "unit_1", "room_number": meta.get("物件名", "").split()[-1] if not house else "1",
                "type": "type_a", "mirror": False, "north_deg": self.p.rot}
        m = re.match(r"(\d+)\s*階", meta.get("所在階", ""))
        unit["floor"] = int(m[1]) if m else 1
        site = None
        for f in features:
            if f == "対面キッチン":
                self.note(None, "「対面キッチン」は器具 kitchen_counter(style: face_to_face)を位置付きで入力すると表せます（移行していません）")
            elif m := re.fullmatch(r"駐車場(\d+)台", f):
                site = {"id": "site"}
                site["parking"] = [{"id": "parking_1", "spaces": int(m[1])}]
            else:
                self.note(None, f"特徴「{f}」は規格に置き場所がないため移行していません")
        if "土地面積" in meta:
            site = site or {"id": "site"}
            site["registered_area_m2"] = old.parse_area(meta["土地面積"])
            self.note(None, "土地面積は登記面積(registered_area_m2)として移しました（実測なら要確認）")
        return listing, building, site, unit


def main():
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    plan = old.parse(src.read_text(encoding="utf-8"))
    mig = Migrator(plan, src.name)
    doc = mig.run()

    class Dumper(yaml.SafeDumper):
        pass

    def flow_list(d, v):  # 座標などの短い配列は1行で
        if all(isinstance(x, (int, float)) for x in v) and len(v) <= 4:
            return d.represent_sequence("tag:yaml.org,2002:seq", v, flow_style=True)
        if all(isinstance(x, str) for x in v) and len(v) <= 14:
            return d.represent_sequence("tag:yaml.org,2002:seq", v, flow_style=True)
        return d.represent_sequence("tag:yaml.org,2002:seq", v)
    Dumper.add_representer(list, flow_list)
    head = f"# {src.name} から from_dsl.py で移行した madori 1.0 文書\n"
    dst.write_text(head + yaml.dump(doc, Dumper=Dumper, allow_unicode=True, sort_keys=False, width=120), encoding="utf-8")
    rep = dst.with_suffix(".migration.txt")
    rep.write_text(f"{src.name} → {dst.name} 移行レポート（推測で埋めずに省略・保留した項目）\n\n"
                   + "\n".join(f"- {n}" for n in mig.notes) + "\n", encoding="utf-8")
    print(f"{dst} と {rep.name} を書き出しました（レポート {len(mig.notes)} 件）")


if __name__ == "__main__":
    main()
