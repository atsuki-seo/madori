#!/usr/bin/env python3
"""madori 1.0 の定義元: 情報モデル(実体・属性・関係)と語彙。規格書の表、JSON Schema、語彙ファイルはここから生成する。

出力:
  schemas/madori.schema.json     ルート(文書全体)
  schemas/core.schema.json       共通の型、平面の位相(ノード・辺・空間)、開口、器具、高さ
  schemas/building.schema.json   建物、建物の階(共用部)、間取りタイプ、住戸と配置、屋根
  schemas/equipment.schema.json  設備、取付方法、電気回路、スイッチの操作対象
  schemas/site.schema.json       敷地、接道、駐車場、位置
  schemas/listing.schema.json    取引条件
  schemas/layout.schema.json     家具配置(提案。計算には使わない)
  vocab.ja.json                  語彙(コード → 日本語名)
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = "https://example.invalid/madori/1.0/"

# ================================================================== 語彙
BUILDING_KINDS = {"mansion": "マンション", "apartment": "アパート", "detached": "一戸建て",
                  "terraced": "テラスハウス", "townhouse": "タウンハウス", "other": "その他"}
STRUCTURES = {"rc": "鉄筋コンクリート造(RC)", "src": "鉄骨鉄筋コンクリート造(SRC)", "s": "鉄骨造(S)",
              "lgs": "軽量鉄骨造", "w": "木造", "cb": "ブロック造", "other": "その他"}
AMENITIES = {"auto_lock": "オートロック", "delivery_box": "宅配ボックス", "elevator": "エレベーター",
             "bicycle_parking": "駐輪場", "motorcycle_parking": "バイク置場", "parking": "駐車場",
             "garbage_station_24h": "24時間ゴミ出し可", "security_camera": "防犯カメラ",
             "internet_free": "インターネット無料", "resident_manager": "管理人常駐"}
SPACE_KINDS = {
    "western": ("洋室", "habitable"), "japanese": ("和室", "habitable"),
    "ldk": ("LDK", "kitchen"), "ld": ("LD", "kitchen"), "dk": ("DK", "kitchen"),
    "l": ("L", "kitchen"), "d": ("D", "kitchen"), "k": ("K", "kitchen"),
    "service_room": ("納戸(S)", "service"),
    "closet": ("クローゼット(CL)", "storage"), "walk_in_closet": ("ウォークインクローゼット(WIC)", "storage"),
    "shoe_closet": ("シューズインクローゼット(SIC)", "storage"),
    "walk_through_closet": ("ウォークスルークローゼット(WTC)", "storage"),
    "pantry": ("パントリー", "storage"), "oshiire": ("押入", "storage"), "storeroom": ("物入", "storage"),
    "bathroom": ("浴室", "wet"), "washroom": ("洗面所", "wet"), "toilet": ("トイレ", "wet"),
    "laundry": ("ランドリールーム", "wet"),
    "entrance": ("玄関", "circulation"), "hallway": ("廊下", "circulation"), "hall": ("ホール", "circulation"),
    "stairs": ("階段", "circulation"), "stairwell": ("階段(上階側)", "circulation"),
    "loft": ("ロフト", "special"), "attic_storage": ("小屋裏収納", "special"), "void": ("吹き抜け", "special"),
    "pipe_space": ("パイプスペース(PS)", "special"), "meter_box": ("メーターボックス(MB)", "special"),
    "garage": ("ビルトインガレージ", "special"),
    "balcony": ("バルコニー", "outdoor"), "roof_balcony": ("ルーフバルコニー", "outdoor"),
    "inner_balcony": ("インナーバルコニー", "outdoor"), "terrace": ("テラス", "outdoor"),
    "private_garden": ("専用庭", "outdoor"), "porch": ("ポーチ", "outdoor"), "wood_deck": ("ウッドデッキ", "outdoor"),
    "common_corridor": ("共用廊下", "common"), "common_hall": ("エントランスホール", "common"),
    "common_stairs": ("共用階段", "common"), "elevator": ("エレベーター", "common"),
    "common_other": ("その他の共用部", "common"),
}
FLOOR_FINISHES = {"flooring": "フローリング", "tatami": "畳", "cushion_floor": "クッションフロア",
                  "carpet": "カーペット", "tile": "タイル", "stone": "石", "concrete": "土間コンクリート",
                  "other": "その他"}
EDGE_KINDS = {"wall": "壁", "railing": "手すり・腰壁(屋外)", "virtual": "仮想境界(壁なし)"}
BEYOND = {"outdoor": "屋外", "common_area": "共用部", "other_unit": "他住戸"}
OPENING_KINDS = {"door": "開き戸", "sliding_door": "引戸", "folding_door": "折れ戸", "window": "窓",
                 "passage": "開口(建具なし)"}
WINDOW_STYLES = {"sliding": "引違い窓", "fixed": "FIX窓", "casement": "すべり出し・開き窓",
                 "double_hung": "上げ下げ窓", "bay": "出窓", "skylight": "天窓", "jalousie": "ルーバー窓"}
FIXTURE_KINDS = {"toilet": "便器", "bathtub": "浴槽", "vanity": "洗面化粧台", "sink": "流し",
                 "cooktop": "コンロ", "range_hood": "レンジフード", "kitchen_counter": "キッチンカウンター",
                 "refrigerator_space": "冷蔵庫置場", "washer_space": "洗濯機置場", "shoe_cabinet": "下駄箱",
                 "built_in_shelf": "造作棚"}
LAYOUT_KINDS = {"bed_single": "シングルベッド", "bed_double": "ダブルベッド", "sofa": "ソファ",
                "dining_table": "ダイニングテーブル", "desk": "机", "chair": "椅子", "tv_board": "テレビボード",
                "wardrobe": "洋服ダンス", "shelf": "棚", "rug": "ラグ", "other": "その他"}
STATUSES = {"installed": "付帯", "ready": "設置可(配線・下地のみ)", "left_behind": "残置物",
            "optional": "有償オプション", "shared": "共用", "absent": "なし"}
CATEGORIES = {"electrical": "電気", "lighting": "照明", "telecom": "通信", "hvac": "空調・暖房・換気",
              "plumbing": "給湯・水回り・ガス", "safety": "防災・防犯", "other": "その他"}
MOUNTS = {"wall": "壁付き", "ceiling": "天井", "floor": "床置き", "space": "部屋(位置なし)", "unit": "住戸全体"}
TRI = {"allowed": "可", "negotiable": "相談", "prohibited": "不可"}
PREFS = ["北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県", "茨城県", "栃木県", "群馬県",
         "埼玉県", "千葉県", "東京都", "神奈川県", "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
         "岐阜県", "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
         "鳥取県", "島根県", "岡山県", "広島県", "山口県", "徳島県", "香川県", "愛媛県", "高知県", "福岡県",
         "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"]
ZONING = {"low_rise_1": "第一種低層住居専用地域", "low_rise_2": "第二種低層住居専用地域",
          "mid_high_1": "第一種中高層住居専用地域", "mid_high_2": "第二種中高層住居専用地域",
          "residential_1": "第一種住居地域", "residential_2": "第二種住居地域", "quasi_residential": "準住居地域",
          "rural_residential": "田園住居地域", "neighborhood_commercial": "近隣商業地域", "commercial": "商業地域",
          "quasi_industrial": "準工業地域", "industrial": "工業地域", "exclusive_industrial": "工業専用地域",
          "none": "指定なし"}
FEATURES = {  # ビルド結果の features.code(導出規則は build.py / SPEC 9.7)
    "separate_bath_toilet": "バス・トイレ別", "independent_vanity": "独立洗面台", "indoor_washer_space": "室内洗濯機置場",
    "face_to_face_kitchen": "対面キッチン", "ih_cooktop": "IHコンロ", "reheating": "追焚機能",
    "warm_water_toilet_seat": "温水洗浄便座", "walk_in_closet": "ウォークインクローゼット",
    "shoe_closet": "シューズインクローゼット", "walk_through_closet": "ウォークスルークローゼット", "pantry": "パントリー",
    "loft": "ロフト", "attic_storage": "小屋裏収納", "floor_heating": "床暖房", "bathroom_dryer": "浴室暖房乾燥機",
    "dishwasher": "食器洗乾燥機", "water_purifier": "浄水器", "optical_outlet": "光コンセント", "wired_lan": "有線LAN",
    "ventilation_24h": "24時間換気", "security_camera": "防犯カメラ", "bs_cs": "BS・CS対応", "catv": "CATV",
    "tv_intercom": "TVモニター付インターホン", "heater_ff": "FF式暖房機", "heater_wood_stove": "薪ストーブ",
    "heater_pellet_stove": "ペレットストーブ", "heater_panel": "パネルヒーター", "heater_storage": "蓄熱暖房機",
    "eco_cute": "エコキュート", "indoor_drying": "室内物干し", "aircon": "エアコン", "corner_unit": "角部屋",
    "top_floor": "最上階",
}
ROAD_KINDS = {"public": "公道", "private": "私道", "designated": "位置指定道路", "article42_2": "2項道路"}

# ================================================================== 部品
MOD: dict[str, dict] = {m: {} for m in ("core", "building", "equipment", "site", "listing", "layout")}
WHERE: dict[str, str] = {}


def define(module, name, schema):
    MOD[module][name] = schema
    WHERE[name] = module


def R(name):
    return {"$ref": f"{WHERE[name]}.schema.json#/$defs/{name}"}


def enum(d, desc=None):
    keys = list(d)
    labels = {k: (v[0] if isinstance(v, tuple) else v) for k, v in d.items()}
    s = {"type": "string", "enum": keys, "enumDescriptions": [labels[k] for k in keys], "x-labels-ja": labels}
    if desc:
        s["description"] = desc
    return s


def obj(props, required=(), desc=None, extra=None):
    s = {"type": "object", "properties": props, "required": list(required), "additionalProperties": False}
    if desc:
        s["description"] = desc
    if extra:
        s.update(extra)
    return s


def arr(item, **kw):
    return {"type": "array", "items": item, **kw}


BOOL = {"type": "boolean"}
INT = {"type": "integer"}
INT0 = {"type": "integer", "minimum": 0}
INT1 = {"type": "integer", "minimum": 1}
TEXT_PATTERN = "^[^{}]*$"   # 波括弧は記述のテンプレートに使うので、展開結果のテキストには入れない(全角の｛｝は使える)
TEXT = {"type": "string", "minLength": 1, "pattern": TEXT_PATTERN, "description": "表示用の自由記述。計算には使わない"}

# ------------------------------------------------------------------ core: 共通の型
define("core", "id", {"type": "string", "pattern": "^[a-z][a-z0-9_]*$",
                      "description": "識別子。ノードはそのノードの表の中で、間取りタイプと建物の階の中の要素はその中で、それ以外は文書全体で一意"})
define("core", "point", {"type": "array", "prefixItems": [INT, INT], "items": False, "minItems": 2, "maxItems": 2,
                         "description": "平面座標 [x, y]。mm の整数。x→右, y→上"})
define("core", "nodes", {"type": "object", "propertyNames": {"pattern": "^[a-z][a-z0-9_]*$"},
                         "additionalProperties": R("point"), "minProperties": 3})
define("core", "id_list", arr(R("id"), minItems=3, uniqueItems=True))
define("core", "year_month", {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])$"})
define("core", "date", {"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$"})
define("core", "yen", {"type": "integer", "minimum": 0, "description": "金額(円, 整数)"})
define("core", "status", {**enum(STATUSES, "状態。省略時は installed(付帯)"), "default": "installed"})
define("core", "ext", {"type": "object", "propertyNames": {"pattern": "^[a-z0-9-]+(\\.[a-z0-9-]+)+$"},
                       "description": "拡張領域。キーはドメイン形式(例: com.example)。規格の計算には使わない"})
define("core", "fudosan_id", {"type": "string", "pattern": "^[0-9]{13}-[0-9]{4}$",
                              "description": "不動産ID(国土交通省ガイドライン): 不動産番号13桁-特定コード4桁"})
define("core", "heights", {"type": "object", "propertyNames": {"pattern": "^[a-z][a-z0-9_]*$"},
                           "additionalProperties": INT, "minProperties": 3,
                           "description": "ノードごとの高さ(mm)。すべての点が1つの平面上にあること"})

# ------------------------------------------------------------------ core: 平面
define("core", "edge", obj({
    "id": R("id"), "from": R("id"), "to": R("id"), "kind": enum(EDGE_KINDS),
    "arc": obj({"sagitta_mm": {"type": "integer", "not": {"const": 0},
                               "description": "矢高。from→to の左側にふくらむとき正。|矢高| は弦長の半分以下"}},
               ["sagitta_mm"], "円弧の辺"),
    "wall": obj({"thickness_mm": {**INT0, "description": "壁厚。0 は辺が仕上げ面そのもの(独立柱の外周など)"},
                 "height_mm": {"type": "integer", "minimum": 1, "description": "レベルの床から壁の上端まで。省略時は天井まで"},
                 "load_bearing": {"type": "boolean", "description": "構造壁(撤去不可)"},
                 "beyond": enum(BEYOND, "片側に空間が無いとき、その先にあるもの。建物の階を書いた場合は計算で出すので書かない")}),
    "railing": obj({"height_mm": INT1, "type": enum({"handrail": "手すり", "parapet": "腰壁"})}),
    "ext": R("ext"),
}, ["id", "from", "to", "kind"], "ノード間の境界", {
    "allOf": [{"if": {"properties": {"kind": {"const": "wall"}}}, "then": {},
               "else": {"not": {"required": ["wall"]}}},
              {"if": {"properties": {"kind": {"const": "railing"}}}, "then": {},
               "else": {"not": {"required": ["railing"]}}}]}))

SPACE_SPECS = {
    **{k: obj({"hanger_pipe": BOOL, "pillow_shelf": BOOL, "shelves": INT0})
       for k, v in SPACE_KINDS.items() if v[1] == "storage"},
    "bathroom": obj({"unit_bath_size": {"type": "string", "pattern": "^[0-9]{4}$",
                                        "description": "ユニットバスの呼び寸法(例: 1616)"}}),
    "stairs": obj({
        "to_level": R("id"),
        "run": obj({"from": R("point"), "to": R("point")}, ["from", "to"], "昇り方向の動線。from(下の段)→to(上の段)"),
        "steps": INT1,
        "shape": enum({"straight": "直階段", "l_shaped": "かね折れ", "u_shaped": "折り返し",
                       "winder": "回り階段", "spiral": "らせん"}),
    }, ["to_level", "run"]),
    "stairwell": obj({"stairs": {**R("id"), "description": "下の階で定義した階段(stairs)のid"}}, ["stairs"]),
    "loft": obj({"access": enum({"ladder": "はしご", "fixed_stairs": "固定階段"})}, ["access"]),
    "attic_storage": obj({"access": enum({"ladder": "はしご", "fixed_stairs": "固定階段"})}, ["access"]),
    **{k: obj({"partition_board": {"type": "boolean", "description": "隔て板(避難用)"}})
       for k, v in SPACE_KINDS.items() if v[1] == "outdoor"},
}
define("core", "ceiling", {"oneOf": [
    obj({"height_mm": INT1}, ["height_mm"], "水平な天井。レベルの床からの高さ"),
    obj({"heights": R("heights")}, ["heights"], "傾いた天井。境界のすべてのノードの高さ(レベルの床から)"),
], "description": "省略時はレベルの既定値"})
define("core", "space", obj({
    "id": R("id"), "kind": enum(SPACE_KINDS), "name": TEXT,
    "boundary": {**R("id_list"), "description": "外周のノードを順に(閉じる点は書かない)"},
    "holes": arr(R("id_list"), description="独立柱など、空間に含まれない穴"),
    "floor_offset_mm": {"type": "integer", "default": 0, "description": "レベルの床からの床の高さのずれ(土間・スキップフロア)"},
    "floor_finish": enum(FLOOR_FINISHES),
    "ceiling": R("ceiling"),
    "spec": {"type": "object"}, "ext": R("ext"),
}, ["id", "kind", "boundary"], "空間(部屋・屋外・共用部)", {
    "allOf": [{"if": {"properties": {"kind": {"const": k}}}, "then": {"properties": {"spec": s}}}
              for k, s in SPACE_SPECS.items()] +
             [{"if": {"properties": {"kind": {"enum": [k for k in SPACE_KINDS if k not in SPACE_SPECS]}}},
               "then": {"not": {"required": ["spec"]}}},
              {"if": {"properties": {"kind": {"enum": ["stairs", "stairwell", "loft", "attic_storage"]}}},
               "then": {"required": ["spec"]}}]}))

define("core", "opening", obj({
    "id": R("id"), "edge": R("id"), "kind": enum(OPENING_KINDS),
    "offset_mm": {"type": "integer", "minimum": 0, "description": "edge.from から開口の端まで(円弧は弧に沿った長さ)"},
    "width_mm": INT1,
    "height_mm": {**INT1, "description": "開口の高さ"},
    "door": obj({"leaf": enum({"single": "片開き", "double": "両開き", "unequal": "親子"}),
                 "into": {"type": "string", "description": "開く先の空間のid、または exterior"},
                 "hinge": enum({"from": "edge.from 側", "to": "edge.to 側"}, "吊元(片開き・親子。親子は親扉側)"),
                 "role": enum({"interior": "室内", "entrance": "玄関", "back_door": "勝手口"})}, ["leaf", "into"]),
    "sliding_door": obj({"style": enum({"single": "片引き", "double": "引違い", "pocket": "引込み"}),
                         "role": enum({"interior": "室内", "entrance": "玄関", "back_door": "勝手口"})}, ["style"]),
    "folding_door": obj({"into": {"type": "string"}, "panels": INT1}, ["into"]),
    "window": obj({"style": enum(WINDOW_STYLES),
                   "sill_mm": {**INT0, "description": "レベルの床から窓の下端まで"},
                   "glazing": enum({"single": "単板", "double": "複層", "triple": "トリプル"}),
                   "accessories": arr(enum({"rain_shutter": "雨戸", "shutter": "シャッター",
                                            "grille": "面格子", "screen": "網戸"}), uniqueItems=True)}),
    "ext": R("ext"),
}, ["id", "edge", "kind", "offset_mm", "width_mm"], "辺の上の開口", {
    "allOf": [{"if": {"properties": {"kind": {"const": k}}},
               "then": ({"required": [k]} if k != "passage" else {}) |
                       {"not": {"anyOf": [{"required": [o]} for o in OPENING_KINDS if o not in (k, "passage")]}}}
              for k in OPENING_KINDS]}))

FIXTURE_SPECS = {
    "toilet": obj({"warm_water_washing": {"type": "boolean", "description": "温水洗浄便座"}}),
    "bathtub": obj({"reheating": {"type": "boolean", "description": "追い焚き"}}),
    "cooktop": obj({"fuel": enum({"gas": "ガス", "ih": "IH", "radiant": "電気(ラジエント)"}), "burners": INT1}),
    "kitchen_counter": obj({"layout": enum({"i": "I型", "l": "L型", "u": "U型", "ii": "II型",
                                            "island": "アイランド", "peninsula": "ペニンシュラ"}),
                            "style": enum({"wall_facing": "壁付き", "face_to_face": "対面"})}, ["layout", "style"]),
    "washer_space": obj({"pan": {"type": "boolean", "description": "防水パンの有無(大きさは size)"}}),
}
define("core", "footprint", {
    "center": R("point"),
    "size": obj({"width_mm": INT1, "depth_mm": INT1}, ["width_mm", "depth_mm"], "幅は正面に平行、奥行は正面方向"),
    "front_deg": {"type": "integer", "minimum": 0, "maximum": 359, "description": "正面が向く方向。+x を0°として反時計回り"},
})
define("core", "fixture", obj({
    "id": R("id"), "kind": enum(FIXTURE_KINDS), "space": R("id"),
    **MOD["core"]["footprint"],
    "status": R("status"), "spec": {"type": "object"}, "ext": R("ext"),
}, ["id", "kind", "space", "center", "size", "front_deg"], "床に据え付けた器具・造作", {
    "allOf": [{"if": {"properties": {"kind": {"const": k}}}, "then": {"properties": {"spec": s}}}
              for k, s in FIXTURE_SPECS.items()] +
             [{"if": {"properties": {"kind": {"enum": [k for k in FIXTURE_KINDS if k not in FIXTURE_SPECS]}}},
               "then": {"not": {"required": ["spec"]}}},
              {"if": {"properties": {"kind": {"const": "kitchen_counter"}}}, "then": {"required": ["spec"]}}]}))
del MOD["core"]["footprint"]
FOOT = {
    "center": R("point"),
    "size": obj({"width_mm": INT1, "depth_mm": INT1}, ["width_mm", "depth_mm"], "幅は正面に平行、奥行は正面方向"),
    "front_deg": {"type": "integer", "minimum": 0, "maximum": 359, "description": "正面が向く方向。+x を0°として反時計回り"},
}
MOD["core"]["fixture"]["properties"].update(FOOT)

# ------------------------------------------------------------------ equipment
EQUIPMENT = {
    "outlet": ("コンセント", "electrical", ["wall", "floor", "ceiling"], obj({
        "gangs": {"type": "integer", "minimum": 1, "maximum": 6, "description": "口数"},
        "grounding": enum({"none": "なし", "e": "接地極付(E)", "et": "接地端子付(ET)", "eet": "接地極・接地端子付(EET)"}),
        "waterproof": {"type": "boolean", "description": "防雨形(WP)"},
        "voltage": {"enum": [100, 200]}, "ampere": {"enum": [15, 20, 30]},
        "usb": BOOL, "locking": {"type": "boolean", "description": "抜け止め(LK)"},
        "purpose": enum({"general": "一般", "aircon": "エアコン用", "kitchen": "キッチン用", "washer": "洗濯機用",
                         "refrigerator": "冷蔵庫用", "microwave": "電子レンジ用", "ev": "EV充電用"}),
    }, ["gangs"])),
    "switch": ("スイッチ", "electrical", ["wall"], obj({
        "ways": {"enum": [1, 3, 4], "description": "1=片切, 3=3路, 4=4路"}, "gangs": INT1,
        "pilot_lamp": {"type": "boolean", "description": "位置表示灯(H)"},
        "indicator_lamp": {"type": "boolean", "description": "確認表示灯(L)"},
        "dimmer": BOOL, "motion_sensor": BOOL}, ["ways"])),
    "distribution_board": ("分電盤", "electrical", ["wall"], obj({
        "contract_ampere": INT1,
        "circuits": arr(obj({"id": R("id"), "number": INT1, "voltage": {"enum": [100, 200]}, "ampere": INT1,
                             "label": TEXT}, ["id", "number", "voltage", "ampere"]), uniqueItems=True)})),
    "light": ("照明", "lighting", ["ceiling", "wall"], obj({
        "kind": enum({"ceiling_socket": "引掛シーリング(器具なし)", "ceiling_light": "シーリングライト",
                      "downlight": "ダウンライト", "pendant": "ペンダント", "bracket": "ブラケット",
                      "spot": "スポットライト", "foot": "足元灯"})})),
    "optical_outlet": ("光コンセント", "telecom", ["wall"], obj({})),
    "telephone_outlet": ("電話用アウトレット", "telecom", ["wall"], obj({})),
    "tv_outlet": ("テレビ端子", "telecom", ["wall"], obj({
        "bands": arr(enum({"terrestrial": "地デジ", "bs": "BS", "cs": "CS", "catv": "CATV", "4k8k": "4K8K"}),
                     minItems=1, uniqueItems=True)})),
    "lan_outlet": ("LANコンセント", "telecom", ["wall"], obj({"category": enum({"cat5e": "Cat5e", "cat6": "Cat6", "cat6a": "Cat6A"})})),
    "multimedia_outlet": ("マルチメディアコンセント", "telecom", ["wall"], obj({})),
    "aircon": ("エアコン", "hvac", ["wall"], obj({
        "capacity_kw": {"type": "number", "exclusiveMinimum": 0}, "rated_room_jo": INT1,
        "voltage": {"enum": [100, 200]}, "width_mm": INT1})),
    "aircon_sleeve": ("エアコン用スリーブ", "hvac", ["wall"], obj({"diameter_mm": INT1})),
    "outdoor_unit": ("室外機置場", "hvac", ["floor", "wall"], obj({})),
    "ventilation_fan": ("換気扇", "hvac", ["ceiling", "wall"], obj({})),
    "ventilation_24h": ("24時間換気システム", "hvac", ["unit"], obj({})),
    "air_inlet": ("給気口", "hvac", ["wall"], obj({})),
    "floor_heating": ("床暖房", "hvac", ["space"], obj({"kind": enum({"hot_water": "温水式", "electric": "電気式"})})),
    "bathroom_dryer": ("浴室暖房乾燥機", "hvac", ["ceiling"], obj({"heating": BOOL})),
    "heater": ("暖房機", "hvac", ["wall", "floor"], obj({
        "kind": enum({"ff": "FF式暖房機", "wood_stove": "薪ストーブ", "pellet_stove": "ペレットストーブ",
                      "panel": "パネルヒーター", "storage": "蓄熱暖房機"}),
        "fuel": enum({"kerosene": "灯油", "gas": "ガス", "electric": "電気", "wood": "薪", "pellet": "ペレット"}),
        "width_mm": INT1}, ["kind"])),
    "kerosene_tank": ("灯油タンク", "hvac", ["floor"], obj({"capacity_l": INT1, "central_supply": BOOL})),
    "water_heater": ("給湯器", "plumbing", ["wall", "floor"], obj({
        "kind": enum({"gas": "ガス", "eco_cute": "エコキュート", "electric": "電気温水器", "kerosene": "石油",
                      "hybrid": "ハイブリッド"}), "capacity_go": INT1})),
    "water_heater_remote": ("給湯リモコン", "plumbing", ["wall"], obj({})),
    "dishwasher": ("食器洗乾燥機", "plumbing", ["space"], obj({"built_in": BOOL})),
    "water_purifier": ("浄水器", "plumbing", ["space"], obj({"kind": enum({"faucet_integrated": "水栓一体型", "undersink": "ビルトイン"})})),
    "gas_outlet": ("ガス栓", "plumbing", ["wall", "floor"], obj({})),
    "faucet": ("水栓", "plumbing", ["wall", "floor"], obj({})),
    "fire_alarm": ("住宅用火災警報器", "safety", ["ceiling", "wall"], obj({"sensor": enum({"smoke": "煙式", "heat": "熱式"})})),
    "gas_alarm": ("ガス警報器", "safety", ["wall"], obj({})),
    "intercom": ("インターホン", "safety", ["wall"], obj({
        "role": enum({"master": "親機", "entrance": "玄関子機"}), "tv_monitor": BOOL, "recording": BOOL})),
    "security_camera": ("防犯カメラ", "safety", ["wall", "ceiling"], obj({})),
    "evacuation_hatch": ("避難ハッチ", "safety", ["floor"], obj({})),
    "drying_rack": ("物干し", "other", ["ceiling", "wall"], obj({
        "kind": enum({"ceiling_pole": "天井付けポール", "wall_arm": "壁付けアーム", "balcony_bracket": "物干し金物"})})),
}
CONSUMERS = ["outlet", "light", "aircon", "ventilation_fan", "ventilation_24h", "floor_heating", "bathroom_dryer",
             "heater", "water_heater", "dishwasher", "intercom", "security_camera", "fire_alarm", "gas_alarm",
             "water_heater_remote"]
mount_defs = {
    "wall": obj({"kind": {"const": "wall"}, "edge": R("id"),
                 "face": {"type": "string", "description": "設備が面する空間のid、または exterior"},
                 "offset_mm": {"type": "integer", "minimum": 0, "description": "edge.from から設備の中心まで(円弧は弧に沿った長さ)"},
                 "height_mm": {"type": "integer", "minimum": 0, "description": "レベルの床から設備の中心まで"}},
                ["kind", "edge", "face", "offset_mm"], "壁付き。辺の上の位置と床からの高さで決まる"),
    "ceiling": obj({"kind": {"const": "ceiling"}, "space": R("id"), "at": R("point")}, ["kind", "space", "at"], "天井付き。平面上の位置で決まる"),
    "floor": obj({"kind": {"const": "floor"}, "space": R("id"), "at": R("point")}, ["kind", "space", "at"], "床置き。平面上の位置で決まる"),
    "space": obj({"kind": {"const": "space"}, "space": R("id")}, ["kind", "space"], "部屋にあるが位置を持たない(不明を含む)"),
    "unit": obj({"kind": {"const": "unit"}}, ["kind"], "住戸全体(24時間換気・宅配ボックスなど)。unit_type.equipment にだけ書く"),
}
for k, v in mount_defs.items():
    define("equipment", f"mount_{k}", v)
define("equipment", "equipment", obj({
    "id": R("id"), "type": enum({k: v[0] for k, v in EQUIPMENT.items()}),
    "mount": {"oneOf": [R(f"mount_{k}") for k in mount_defs]},
    "status": R("status"), "optional_price_yen": R("yen"),
    "quantity": {"type": "integer", "minimum": 1, "default": 1, "description": "位置を持たない取付(space/unit)のときだけ"},
    "circuit": {**R("id"), "description": "つながる分電盤の回路のid"},
    "controls": arr(R("id"), minItems=1, uniqueItems=True, description="スイッチが操作する設備のid"),
    "group": {**R("id"), "description": "3路・4路スイッチの組のid(同じ組のスイッチは同じものを操作する)"},
    "spec": {"type": "object"}, "ext": R("ext"),
}, ["id", "type", "mount"], "設備", {
    "allOf": [{"if": {"properties": {"type": {"const": k}}},
               "then": {"properties": {"spec": v[3], "mount": {"properties": {"kind": {"enum": v[2] + (
                   ["space"] if "space" not in v[2] and "unit" not in v[2] else [])}}}},
                        **({"required": ["spec"]} if v[3].get("required") else {})}}
              for k, v in EQUIPMENT.items()] + [
        {"if": {"properties": {"status": {"const": "optional"}}, "required": ["status"]},
         "then": {}, "else": {"not": {"required": ["optional_price_yen"]}}},
        {"if": {"properties": {"type": {"const": "switch"}}}, "then": {},
         "else": {"not": {"anyOf": [{"required": ["controls"]}, {"required": ["group"]}]}}},
        {"if": {"properties": {"type": {"enum": CONSUMERS}}}, "then": {},
         "else": {"not": {"required": ["circuit"]}}},
    ]}))

# ------------------------------------------------------------------ core: レベル
define("core", "level", obj({
    "id": R("id"), "name": TEXT,
    "kind": enum({"storey": "階", "mezzanine": "中間層(ロフト階)"},
                 "階は建物の階に1つずつ対応する。中間層はロフト・小屋裏収納・吹き抜け・階段の上階側だけを置け、階として数えない"),
    "order": {"type": "integer", "minimum": 0, "description": "住戸内の上下の順番。0が最下(必ず階)"},
    "elevation_mm": {"type": "integer", "description": "階: order 0 の階の床からの高さ(建物の階を書いた場合は書かない)。"
                                                     "中間層: すぐ下の階の床からの高さ(必須)"},
    "default_ceiling_height_mm": INT1,
    "nodes": R("nodes"), "edges": arr(R("edge")), "spaces": arr(R("space"), minItems=1),
    "openings": arr(R("opening")), "fixtures": arr(R("fixture")), "equipment": arr(R("equipment")),
    "ext": R("ext"),
}, ["id", "name", "kind", "order", "nodes", "edges", "spaces"], "住戸のレベル(階または中間層)"))

# ------------------------------------------------------------------ layout
define("layout", "layout_item", obj({"id": R("id"), "kind": enum(LAYOUT_KINDS), "label": TEXT,
                                     "level": R("id"), "space": R("id"), **FOOT},
                                    ["id", "kind", "level", "space", "center", "size", "front_deg"], "置く家具1つ"))
define("layout", "layout", obj({"id": R("id"), "name": TEXT, "items": arr(R("layout_item"), minItems=1)},
                               ["id", "name", "items"], "家具配置の提案。設備・特徴・面積の計算には使わない"))

# ------------------------------------------------------------------ building
define("building", "unit_type", obj({
    "id": R("id"), "name": TEXT,
    "levels": arr(R("level"), minItems=1),
    "equipment": arr(R("equipment"), description="住戸全体の設備(mount: unit)"),
    "layouts": arr(R("layout")),
    "ext": R("ext"),
}, ["id", "levels"], "間取りタイプ(形と設備)"))
define("building", "placement", obj({
    "floor": {**R("id"), "description": "order 0 のレベルを置く建物の階のid"},
    "origin": {**R("point"), "description": "住戸の原点を置く、建物座標の点"},
    "rotation_deg": {"enum": [0, 90, 180, 270], "description": "反転の後に、反時計回りに回す角度"},
}, ["floor", "origin", "rotation_deg"], "建物の階への住戸の配置"))
define("building", "unit", obj({
    "id": R("id"), "room_number": {**TEXT, "description": "部屋番号(表示用。例: 203)"}, "type": R("id"),
    "mirror": {"type": "boolean", "description": "true で間取りタイプを左右反転 (x→-x)"},
    "placement": R("placement"),
    "floor": {"type": "integer", "not": {"const": 0}, "description": "order 0 のレベルが何階か(地下は負数)。配置を書いた場合は書かない"},
    "north_deg": {"type": "number", "minimum": 0, "exclusiveMaximum": 360,
                  "description": "反転後の住戸の図の +y を0°として時計回りに真北の方向。配置を書いた場合は書かない"},
    "corner": {"type": "boolean", "description": "角部屋。配置を書いた場合は書かない(計算で出す)"},
    "registered_area_m2": {"type": "number", "exclusiveMinimum": 0, "description": "登記面積(内法)"},
    "gas": enum({"city_gas": "都市ガス", "lp_gas": "プロパンガス", "none": "なし(オール電化)"}),
    "external_ids": obj({"fudosan_id": R("fudosan_id")}),
    "ext": R("ext"),
}, ["id", "type", "mirror"], "住戸(間取りタイプの実体)", {
    "if": {"required": ["placement"]},
    "then": {"not": {"anyOf": [{"required": ["floor"]}, {"required": ["north_deg"]}, {"required": ["corner"]}]}},
    "else": {"required": ["floor", "north_deg"]}}))
define("building", "building_floor", obj({
    "id": R("id"), "number": {"type": "integer", "not": {"const": 0}, "description": "階数(地下は負数)"},
    "elevation_mm": {"type": "integer", "description": "建物の基準(±0)からこの階の床までの高さ"},
    "nodes": R("nodes"), "edges": arr(R("edge")), "spaces": arr(R("space")), "openings": arr(R("opening")),
    "ext": R("ext"),
}, ["id", "number", "elevation_mm", "nodes", "edges", "spaces"], "建物の階。共用部と外形を建物座標で書く"))
define("building", "roof", obj({
    "nodes": R("nodes"),
    "planes": arr(obj({"id": R("id"), "boundary": R("id_list"),
                       "heights": {**R("heights"), "description": "建物の基準(±0)からの高さ。境界のすべてのノード"}},
                      ["id", "boundary", "heights"]), minItems=1),
}, ["nodes", "planes"], "屋根面。建物座標(建物の階が無い一戸建ては住戸の座標)"))
define("building", "building", obj({
    "id": R("id"), "name": TEXT, "kind": enum(BUILDING_KINDS), "structure": enum(STRUCTURES),
    "floors_above": INT1, "floors_below": INT0, "total_units": INT1, "built": R("year_month"),
    "amenities": arr(enum(AMENITIES), uniqueItems=True),
    "north_deg": {"type": "number", "minimum": 0, "exclusiveMaximum": 360,
                  "description": "建物座標の +y を0°として時計回りに真北の方向。建物の階を書く場合は必須"},
    "placement": obj({"origin": R("point"), "rotation_deg": {"enum": [0, 90, 180, 270]}},
                     ["origin", "rotation_deg"], "敷地座標での建物の位置"),
    "floors": arr(R("building_floor"), minItems=1),
    "roof": R("roof"),
    "unit_types": arr(R("unit_type"), minItems=1),
    "units": arr(R("unit"), minItems=1),
    "external_ids": obj({"fudosan_id": R("fudosan_id")}),
    "ext": R("ext"),
}, ["id", "kind", "structure", "floors_above", "built", "unit_types", "units"], "建物", {
    "if": {"required": ["floors"]}, "then": {"required": ["north_deg"]}}))

# ------------------------------------------------------------------ 来歴(評価器が展開結果に書く)
define("core", "provenance", obj({
    "evaluator": obj({"name": TEXT, "version": TEXT}, ["name", "version"], "展開した評価器"),
    "source_sha256": {"type": "string", "pattern": "^[0-9a-f]{64}$", "description": "記述ファイルのSHA-256"},
    "params": {"type": "object", "description": "評価に使ったパラメータの最終値"},
    "imports": {"type": "object", "description": "取り込んだライブラリの別名ごとの SHA-256",
                "additionalProperties": {"type": "string", "pattern": "^[0-9a-f]{64}$"}},
    "rules_applied": {"type": "object", "description": "規則のidごとに、適用した住戸のidの一覧",
                      "additionalProperties": {"type": "array", "items": {"type": "string"}}},
    "changes": {"type": "array", "description": "変更文書を適用した場合、その SHA-256 の一覧(適用順)",
                "items": {"type": "string", "pattern": "^[0-9a-f]{64}$"}},
}, ["evaluator"], "来歴。記述から展開結果を作ったときの条件。評価器が書き、人は書かない"))

# ------------------------------------------------------------------ site
define("site", "site", obj({
    "id": R("id"),
    "registered_area_m2": {"type": "number", "exclusiveMinimum": 0, "description": "登記面積(㎡)"},
    "boundary": arr(R("point"), minItems=3, description="敷地の形(敷地座標, mm)"),
    "location": obj({"lat": {"type": "number", "minimum": 20, "maximum": 46},
                     "lon": {"type": "number", "minimum": 122, "maximum": 154}},
                    ["lat", "lon"], "代表点の緯度経度(JGD2011, EPSG:6668, 度)"),
    "land_category": enum({"residential": "宅地", "field": "畑", "paddy": "田", "forest": "山林",
                           "miscellaneous": "雑種地", "other": "その他"}),
    "rights": enum({"ownership": "所有権", "leasehold_old": "旧法借地権", "leasehold": "普通借地権",
                    "fixed_term_leasehold": "定期借地権"}),
    "zoning": enum(ZONING),
    "building_coverage_pct": {"type": "number", "minimum": 0, "maximum": 100},
    "floor_area_ratio_pct": {"type": "number", "minimum": 0},
    "roads": arr(obj({"boundary_edge": {"type": "integer", "minimum": 0, "description": "boundary の i 番目の点から i+1 番目の点への辺"},
                      "kind": enum(ROAD_KINDS), "width_mm": INT1, "frontage_mm": INT1, "setback_required": BOOL},
                     ["boundary_edge", "kind", "width_mm", "frontage_mm"])),
    "parking": arr(obj({"id": R("id"), "spaces": INT1, "roofed": BOOL,
                        "boundary": arr(R("point"), minItems=3)}, ["id", "spaces"])),
    "external_ids": obj({"fudosan_ids": arr(R("fudosan_id"), minItems=1, uniqueItems=True,
                                            description="筆ごとの不動産ID")}),
    "ext": R("ext"),
}, ["id"], "敷地"))

# ------------------------------------------------------------------ listing
define("listing", "amount", {"oneOf": [obj({"yen": R("yen")}, ["yen"]),
                                       obj({"months": {"type": "number", "minimum": 0, "multipleOf": 0.5}}, ["months"])],
                             "description": "円か、賃料の何か月分か。どちらか一方"})
define("listing", "availability", {"description": "入居・引渡しの時期", "oneOf": [obj({"kind": {"const": "immediate"}}, ["kind"]),
                                             obj({"kind": {"const": "negotiable"}}, ["kind"]),
                                             obj({"kind": {"const": "date"}, "date": R("date")}, ["kind", "date"]),
                                             obj({"kind": {"const": "month"}, "year_month": R("year_month")}, ["kind", "year_month"])]})
define("listing", "listing", obj({
    "title": TEXT,
    "target": obj({"kind": enum({"unit": "住戸", "building": "建物"}), "ref": R("id")}, ["kind", "ref"]),
    "transaction": enum({"rent": "賃貸", "sale": "売買"}),
    "sale": obj({"price_yen": R("yen"),
                 "price_tax": enum({"included": "税込", "excluded": "税別", "not_applicable": "非課税"}),
                 "condition": enum({"new": "新築", "used": "中古"}), "handover": R("availability"),
                 "management_fee_yen": R("yen"), "repair_reserve_yen": R("yen")}, ["price_yen", "condition"]),
    "rent": obj({"rent_yen": R("yen"), "management_fee_yen": R("yen"), "common_fee_yen": R("yen"),
                 "deposit": R("amount"), "key_money": R("amount"), "renewal_fee": R("amount"),
                 "contract": obj({"kind": enum({"ordinary": "普通借家", "fixed_term": "定期借家"}), "term_months": INT1},
                                 ["kind", "term_months"]),
                 "available": R("availability")}, ["rent_yen"]),
    "address": obj({"postal_code": {"type": "string", "pattern": "^[0-9]{3}-[0-9]{4}$"},
                    "prefecture": {"enum": PREFS}, "municipality": TEXT, "town": TEXT, "rest": TEXT,
                    "lg_code": {"type": "string", "pattern": "^[0-9]{6}$",
                                "description": "全国地方公共団体コード(6桁)。外部データへのリンクで、計算には使わない"}},
                   ["prefecture", "municipality"]),
    "access": arr(obj({"line": TEXT, "station": TEXT, "walk_min": INT0,
                       "bus": obj({"ride_min": INT0, "stop": TEXT}, ["ride_min", "stop"])}, ["station", "walk_min"])),
    "conditions": obj({k: enum(TRI) for k in ("pets", "musical_instruments", "office_use", "roommates", "children", "elderly")}),
    "remarks": arr(TEXT),
    "ext": R("ext"),
}, ["transaction", "target"], "取引条件", {
    "allOf": [
        {"if": {"properties": {"transaction": {"const": "rent"}}}, "then": {"required": ["rent"], "not": {"required": ["sale"]}}},
        {"if": {"properties": {"transaction": {"const": "sale"}}}, "then": {"required": ["sale"], "not": {"required": ["rent"]}}},
    ]}))


ROOT = obj({"madori": {"const": "1.0", "description": "規格の版"}, "listing": R("listing"), "site": R("site"),
            "buildings": arr(R("building"), minItems=1, description="建物"),
            "provenance": R("provenance")}, ["madori", "buildings"])

vocab = {
    "building_kind": BUILDING_KINDS, "structure": STRUCTURES, "amenity": AMENITIES,
    "space_kind": {k: v[0] for k, v in SPACE_KINDS.items()}, "space_group": {k: v[1] for k, v in SPACE_KINDS.items()},
    "floor_finish": FLOOR_FINISHES, "edge_kind": EDGE_KINDS, "beyond": BEYOND,
    "opening_kind": OPENING_KINDS, "window_style": WINDOW_STYLES, "fixture_kind": FIXTURE_KINDS,
    "layout_kind": LAYOUT_KINDS, "status": STATUSES, "equipment_category": CATEGORIES, "mount": MOUNTS,
    "equipment": {k: {"label": v[0], "category": v[1], "mounts": v[2]} for k, v in EQUIPMENT.items()},
    "zoning": ZONING, "road_kind": ROAD_KINDS, "condition": TRI,
    "feature": {**FEATURES, **AMENITIES},
}

# ================================================================== 説明の補完と一貫性の検査
DEFAULT_DESC = {
    "id": "識別子", "ext": "拡張領域(規格の計算には使わない)", "spec": "種類ごとの仕様", "name": "表示名",
    "status": "状態", "kind": "種類", "label": "表示用の名前", "title": "表示用の題名", "type": "種類",
    "nodes": "ノード(id → 座標)", "edges": "辺", "spaces": "空間", "openings": "開口", "fixtures": "器具",
    "equipment": "設備", "boundary": "外周のノード(順に)", "heights": "ノードごとの高さ(mm)",
    "width_mm": "幅(mm)", "height_mm": "高さ(mm)", "depth_mm": "奥行(mm)", "center": "中心の座標",
    "external_ids": "外部の識別子(参照のみ)", "remarks": "備考(表示専用)", "number": "番号",
    "voltage": "電圧(V)", "ampere": "定格電流(A)", "role": "役割", "style": "形式", "layout": "形",
    "fuel": "燃料", "sensor": "感知方式", "category": "カテゴリー", "access": "上り下りの方法",
    "levels": "レベル", "units": "住戸", "unit_types": "間取りタイプ", "floors": "建物の階",
    "planes": "屋根面", "items": "家具", "layouts": "家具配置の提案", "roof": "屋根",
    "placement": "配置", "from": "始点のノード", "to": "終点のノード", "into": "開く先の空間のid、または exterior",
}
DESC = {  # 定義名.項目名 → 説明(既定値より優先)
    "edge.kind": "辺の種類", "edge.wall": "壁としての属性", "edge.railing": "手すり・腰壁としての属性",
    "edge.arc": "円弧にする場合の矢高", "space.kind": "空間の種類", "space.floor_finish": "床の仕上げ",
    "space.ceiling": "天井", "space.spec": "空間の種類ごとの仕様", "opening.kind": "開口の種類",
    "opening.edge": "開口がある辺のid", "opening.door": "開き戸の属性", "opening.sliding_door": "引戸の属性",
    "opening.folding_door": "折れ戸の属性", "opening.window": "窓の属性", "fixture.kind": "器具の種類",
    "fixture.space": "器具がある空間のid", "fixture.size": "幅と奥行", "level.kind": "階か中間層か",
    "space.spec.steps": "段数", "fixture.spec.burners": "口数", "equipment.spec.gangs": "口数",
    "equipment.spec.contract_ampere": "契約電流(A)", "equipment.spec.rated_room_jo": "適用畳数の目安",
    "equipment.spec.diameter_mm": "直径(mm)", "equipment.spec.capacity_l": "容量(L)", "equipment.spec.capacity_go": "号数",
    "site.roads.frontage_mm": "接道の長さ(mm)", "listing.rent.contract.term_months": "契約期間(か月)",
    "listing.access.walk_min": "徒歩(分)", "listing.access.bus.ride_min": "バスの乗車時間(分)",
    "opening.door.leaf": "扉の形(片開き・両開き・親子)", "opening.window.glazing": "ガラス",
    "opening.folding_door.panels": "扉の枚数", "level.default_ceiling_height_mm": "天井を書かない空間の天井の高さ(レベルの床から, mm)",
    "equipment.type": "設備の種類", "equipment.mount": "取付方法", "equipment.optional_price_yen": "有償オプションの価格(円)",
    "unit.type": "間取りタイプのid", "unit.gas": "ガスの種類", "building.kind": "建物の種類", "building.structure": "構造",
    "building.floors_above": "地上階数", "building.floors_below": "地下階数", "building.total_units": "総戸数",
    "building.built": "築年月", "building.amenities": "共用設備", "building.placement": "敷地座標での建物の位置",
    "site.land_category": "地目", "site.rights": "土地の権利", "site.zoning": "用途地域",
    "site.building_coverage_pct": "建ぺい率(%)", "site.floor_area_ratio_pct": "容積率(%)", "site.roads": "接道",
    "site.parking": "駐車場", "listing.target": "取引の対象(住戸か建物)", "listing.transaction": "賃貸か売買か",
    "listing.sale": "売買の条件", "listing.rent": "賃貸の条件", "listing.address": "所在地", "listing.access": "交通",
    "listing.conditions": "入居条件", "layout_item.level": "家具を置くレベルのid", "layout_item.space": "家具を置く空間のid",
    "unit_type.equipment": "住戸全体の設備(mount: unit)", "building_floor.openings": "共用部の開口",
    "space.spec.hanger_pipe": "ハンガーパイプがある", "space.spec.pillow_shelf": "枕棚がある",
    "space.spec.shelves": "棚の段数", "space.spec.to_level": "上がった先のレベルのid",
    "opening.window.accessories": "付属品", "unit.external_ids.fudosan_id": "住戸の不動産ID",
    "building.external_ids.fudosan_id": "建物の不動産ID", "building.placement.origin": "敷地座標での建物の原点",
    "building.placement.rotation_deg": "反時計回りの回転(0/90/180/270)",
    "mount_wall.edge": "取り付ける辺のid", "mount_ceiling.space": "設備がある空間のid", "mount_ceiling.at": "天井の位置(平面座標)",
    "mount_floor.space": "設備がある空間のid", "mount_floor.at": "床の位置(平面座標)", "mount_space.space": "設備がある空間のid",
    "equipment.spec.usb": "USB給電口付き", "equipment.spec.dimmer": "調光器付き", "equipment.spec.motion_sensor": "人感センサー付き",
    "equipment.spec.circuits": "分岐回路", "equipment.spec.bands": "対応する放送", "equipment.spec.capacity_kw": "冷房能力(kW)",
    "equipment.spec.heating": "暖房機能付き", "equipment.spec.central_supply": "集中給油方式",
    "equipment.spec.built_in": "ビルトイン", "equipment.spec.tv_monitor": "画面付き", "equipment.spec.recording": "録画機能付き",
    "site.location.lat": "緯度(度)", "site.location.lon": "経度(度)", "site.roads.setback_required": "セットバックが必要",
    "site.parking.roofed": "屋根付き", "amount.yen": "金額(円)", "amount.months": "賃料の何か月分か(0.5刻み)",
    "availability.date": "日付", "availability.year_month": "年月", "listing.target.ref": "対象の住戸または建物のid",
    "listing.sale.price_yen": "価格(円)", "listing.sale.handover": "引渡し時期",
    "listing.sale.management_fee_yen": "管理費(円/月)", "listing.sale.repair_reserve_yen": "修繕積立金(円/月)",
    "listing.rent.rent_yen": "賃料(円/月)", "listing.rent.management_fee_yen": "管理費(円/月)",
    "listing.rent.common_fee_yen": "共益費(円/月)", "listing.rent.deposit": "敷金", "listing.rent.key_money": "礼金",
    "listing.rent.renewal_fee": "更新料", "listing.rent.contract": "契約形態と期間", "listing.rent.available": "入居可能時期",
    "listing.address.postal_code": "郵便番号", "listing.address.prefecture": "都道府県(JIS X 0401 の名前)",
    "listing.access.bus": "バスを使う場合", "document.listing": "取引条件", "document.site": "敷地",
    "document.provenance": "来歴(評価器が書く)",
}


def walk_props():
    """(定義名, 項目名, スキーマ) をすべて列挙する。入れ子のオブジェクトは「定義名.親項目」を定義名とする。"""
    out = []

    def rec(owner, sch):
        if not isinstance(sch, dict):
            return
        for key in ("oneOf", "anyOf", "allOf"):
            for s in sch.get(key, []):
                rec(owner, s)
        for key in ("then", "else"):
            if key in sch:
                rec(owner, sch[key])
        if "properties" in sch:
            for p, ps in sch["properties"].items():
                out.append((owner, p, ps))
                rec(f"{owner}.{p}", ps)
        if sch.get("type") == "array":
            rec(owner, sch.get("items", {}))
    for m, defs in MOD.items():
        for n, s in defs.items():
            rec(n, s)
    rec("document", ROOT)
    return out


def fill_descriptions():
    """共有している部分スキーマ(INT1 など)に説明を書くと他の項目に漏れるので、先に定義をすべて複製してから書く。"""
    import json as _json
    global ROOT
    for m in MOD:
        for n in MOD[m]:
            MOD[m][n] = _json.loads(_json.dumps(MOD[m][n]))
    ROOT = _json.loads(_json.dumps(ROOT))
    missing = []
    for owner, p, ps in walk_props():
        if "description" in ps or ps.get("const") is not None:
            continue
        d = DESC.get(f"{owner}.{p}") or DESC.get(f"{owner.split('.')[0]}.{p}") or DEFAULT_DESC.get(p)
        if d is None and "x-labels-ja" in ps:
            continue
        if d is None:
            missing.append(f"{owner}.{p}")
        elif "$ref" in ps:
            ps["description"] = d          # $ref と並べた description は注釈として扱われる
        else:
            ps["description"] = d
    return missing


def is_text(ps):
    if ps.get("minLength") == 1 and ps.get("type") == "string" and ps.get("pattern", TEXT_PATTERN) == TEXT_PATTERN \
            and "enum" not in ps:
        return True
    return ps.get("type") == "array" and is_text(ps.get("items", {}))


def text_fields():
    """自由記述の項目名。式として読まない項目。"""
    return sorted({p for _, p, ps in walk_props() if is_text(ps)})


def check_consistency():
    """同じ項目名が、自由記述とそれ以外の両方に使われていないか。"""
    kinds = {}
    bad = []
    for owner, p, ps in walk_props():
        k = "text" if is_text(ps) else "value"
        if p in kinds and kinds[p][0] != k:
            bad.append(f"{p}: {kinds[p][1]} と {owner}")
        kinds.setdefault(p, (k, owner))
    return bad


# 参照(id)を持つ項目: 部品の取り込みで、部品の中で定義したidを指していれば付け替える
REF_FIELDS = {
    "from", "to", "boundary", "holes", "edge", "into", "space", "face", "circuit", "controls",
    "to_level", "stairs", "level",
}
