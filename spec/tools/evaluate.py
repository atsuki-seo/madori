#!/usr/bin/env python3
"""madori 1.0 記述の評価器(参照実装)。記述(式・繰り返し・条件・部品・規則)を、確定した値だけの展開結果にする。

  python3 tools/evaluate.py source.yaml [out.yaml] [--param 名前=値 ...]
  python3 tools/evaluate.py --changes changes.yaml [out.yaml]      変更文書を基準の展開結果に適用する

評価の手順は SPEC 5章・6章・7章に従う。同じ入力(記述・ライブラリ・パラメータ)からは、いつ・どこで評価しても同じ展開結果になる。
"""
from __future__ import annotations

import copy
import hashlib
import math
import re
import sys
from fractions import Fraction
from pathlib import Path

import yaml

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
sys.path.insert(0, str(TOOLS.parent / "definitions"))
import model  # noqa: E402

EVALUATOR = {"name": "madori-reference-evaluator", "version": "0.1"}
MAX_ITEMS = 100_000
TEXT = set(model.text_fields())
REFS = model.REF_FIELDS
ID_RE = re.compile(r"^[a-z][a-z0-9_]*$")
MAP_KEY_FIELDS = {"nodes", "heights"}          # キーが id の表(キーにもテンプレートを使える)
GEN_KEYS = {"repeat", "when"}
PLANE_LISTS = ("edges", "spaces", "openings", "fixtures", "equipment")


class EvalError(Exception):
    def __init__(self, code, path, msg):
        self.code, self.path, self.msg = code, path, msg
        super().__init__(f"{code} {'/'.join(map(str, path)) or '(文書)'}: {msg}")


# ================================================================== 式
TOKEN = re.compile(r'\s*(?:(\d+(?:\.\d+)?)|("(?:[^"\\]|\\.)*")|(//|==|!=|<=|>=|[-+*/%<>(),.])|([A-Za-z_][A-Za-z0-9_]*))')
KEYWORDS = {"and", "or", "not", "true", "false"}


def tokenize(src, path):
    pos, out = 0, []
    while pos < len(src):
        if src[pos:].strip() == "":
            break
        m = TOKEN.match(src, pos)
        if not m or m.end() == pos:
            raise EvalError("EVL-01", path, f"式「{src}」の {pos + 1} 文字目を読めません")
        num, s, op, name = m.groups()
        out.append(("num", Fraction(num)) if num else ("str", s[1:-1].replace('\\"', '"')) if s else
                   ("op", op) if op else ("kw", name) if name in KEYWORDS else ("name", name))
        pos = m.end()
    out.append(("end", None))
    return out


class Parser:
    """EBNF は SPEC 5.3。比較は連結しない(a < b < c は構文エラー)。"""

    def __init__(self, src, path):
        self.t, self.i, self.src, self.path = tokenize(src, path), 0, src, path

    def peek(self):
        return self.t[self.i]

    def take(self, kind=None, val=None):
        tk = self.t[self.i]
        if (kind and tk[0] != kind) or (val is not None and tk[1] != val):
            raise EvalError("EVL-01", self.path, f"式「{self.src}」: {val or kind} が必要な所に {tk[1]!r} があります")
        self.i += 1
        return tk

    def parse(self):
        e = self.or_()
        if self.peek()[0] != "end":
            raise EvalError("EVL-01", self.path, f"式「{self.src}」: 余分な {self.peek()[1]!r} があります")
        return e

    def or_(self):
        e = self.and_()
        while self.peek() == ("kw", "or"):
            self.take()
            e = ("or", e, self.and_())
        return e

    def and_(self):
        e = self.not_()
        while self.peek() == ("kw", "and"):
            self.take()
            e = ("and", e, self.not_())
        return e

    def not_(self):
        if self.peek() == ("kw", "not"):
            self.take()
            return ("not", self.not_())
        return self.cmp()

    def cmp(self):
        e = self.add()
        if self.peek()[0] == "op" and self.peek()[1] in ("==", "!=", "<", "<=", ">", ">="):
            op = self.take()[1]
            e = ("cmp", op, e, self.add())
            if self.peek()[0] == "op" and self.peek()[1] in ("==", "!=", "<", "<=", ">", ">="):
                raise EvalError("EVL-01", self.path, f"式「{self.src}」: 比較は連結できません")
        return e

    def add(self):
        e = self.mul()
        while self.peek()[0] == "op" and self.peek()[1] in ("+", "-"):
            e = ("bin", self.take()[1], e, self.mul())
        return e

    def mul(self):
        e = self.unary()
        while self.peek()[0] == "op" and self.peek()[1] in ("*", "/", "//", "%"):
            e = ("bin", self.take()[1], e, self.unary())
        return e

    def unary(self):
        if self.peek() == ("op", "-"):
            self.take()
            return ("neg", self.unary())
        return self.primary()

    def primary(self):
        kind, val = self.peek()
        if kind == "num":
            self.take()
            return ("lit", val)
        if kind == "str":
            self.take()
            return ("lit", val)
        if kind == "kw" and val in ("true", "false"):
            self.take()
            return ("lit", val == "true")
        if kind == "op" and val == "(":
            self.take()
            e = self.or_()
            self.take("op", ")")
            return e
        if kind == "name":
            self.take()
            if self.peek() == ("op", "("):
                self.take()
                args = []
                if self.peek() != ("op", ")"):
                    args.append(self.or_())
                    while self.peek() == ("op", ","):
                        self.take()
                        args.append(self.or_())
                self.take("op", ")")
                return ("call", val, args)
            parts = [val]
            while self.peek() == ("op", "."):
                self.take()
                parts.append(self.take("name")[1])
            return ("name", parts)
        raise EvalError("EVL-01", self.path, f"式「{self.src}」: {val!r} は使えません")


_cache: dict[str, tuple] = {}


def parse_expr(src, path):
    if src not in _cache:
        _cache[src] = Parser(src, path).parse()
    return _cache[src]


def names_in(ast, acc=None):
    acc = set() if acc is None else acc
    if ast[0] == "name":
        acc.add(".".join(ast[1]))
    for x in ast[1:]:
        if isinstance(x, tuple):
            names_in(x, acc)
        elif isinstance(x, list):
            for y in x:
                if isinstance(y, tuple):
                    names_in(y, acc)
    return acc


def is_num(v):
    return isinstance(v, Fraction)


def need_num(v, path, what):
    if v is None:
        raise EvalError("EVL-15", path, f"{what}が不明(null)です")
    if not is_num(v):
        raise EvalError("EVL-03", path, f"{what}は数である必要があります（{v!r}）")
    return v


def need_bool(v, path, what):
    if v is None:
        raise EvalError("EVL-15", path, f"{what}が不明(null)です")
    if not isinstance(v, bool):
        raise EvalError("EVL-03", path, f"{what}は真偽値である必要があります（{v!r}）")
    return v


def years_since(v, env, path):
    if "as_of" not in env:
        raise EvalError("EVL-11", path, "years_since を使うには、パラメータ as_of(基準日 YYYY-MM-DD)が必要です")
    m = re.fullmatch(r"(\d{4})-(\d{2})(?:-(\d{2}))?", str(v))
    a = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", str(env["as_of"]))
    if not m or not a:
        raise EvalError("EVL-03", path, f"years_since の引数と as_of は年月・日付の文字列です（{v!r}, {env['as_of']!r}）")
    y, mo, d = int(m[1]), int(m[2]), int(m[3] or 1)
    ay, am, ad = int(a[1]), int(a[2]), int(a[3])
    return Fraction(ay - y - (1 if (am, ad) < (mo, d) else 0))


def ev(ast, env, path):
    k = ast[0]
    if k == "lit":
        return ast[1]
    if k == "name":
        parts = ast[1]
        if parts[0] not in env:
            raise EvalError("EVL-02", path, f"名前「{'.'.join(parts)}」が定義されていません")
        v = env[parts[0]]
        for p in parts[1:]:
            if not isinstance(v, dict) or p not in v:
                raise EvalError("EVL-02", path, f"名前「{'.'.join(parts)}」が定義されていません")
            v = v[p]
        return v
    if k == "neg":
        return -need_num(ev(ast[1], env, path), path, "単項の -")
    if k == "not":
        return not need_bool(ev(ast[1], env, path), path, "not の対象")
    if k in ("and", "or"):
        a = need_bool(ev(ast[1], env, path), path, f"{k} の左辺")
        if (k == "and" and not a) or (k == "or" and a):
            return a
        return need_bool(ev(ast[2], env, path), path, f"{k} の右辺")
    if k == "bin":
        op = ast[1]
        a = need_num(ev(ast[2], env, path), path, f"{op} の左辺")
        b = need_num(ev(ast[3], env, path), path, f"{op} の右辺")
        if op == "+":
            return a + b
        if op == "-":
            return a - b
        if op == "*":
            return a * b
        if b == 0:
            raise EvalError("EVL-03", path, "0 で割っています")
        if op == "/":
            return a / b
        if op == "//":
            return Fraction(math.floor(a / b))
        return a - b * math.floor(a / b)            # %: 割る数と同じ符号の余り
    if k == "cmp":
        op = ast[1]
        a, b = ev(ast[2], env, path), ev(ast[3], env, path)
        if a is None or b is None:
            raise EvalError("EVL-15", path, "比較の対象が不明(null)です")
        if type(a) is not type(b):
            raise EvalError("EVL-03", path, f"型の違う値を比較しています（{a!r} と {b!r}）")
        if op in ("==", "!="):
            return (a == b) == (op == "==")
        if not is_num(a):
            raise EvalError("EVL-03", path, f"大小を比べられるのは数だけです（{a!r}）")
        return {"<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b}[op]
    if k == "call":
        name, args = ast[1], ast[2]
        if name == "if":
            if len(args) != 3:
                raise EvalError("EVL-01", path, "if は引数を3つ取ります: if(条件, 真のとき, 偽のとき)")
            return ev(args[1] if need_bool(ev(args[0], env, path), path, "if の条件") else args[2], env, path)
        vals = [ev(a, env, path) for a in args]
        if name in ("min", "max"):
            if not vals:
                raise EvalError("EVL-01", path, f"{name} には引数が1つ以上必要です")
            return (min if name == "min" else max)(need_num(v, path, f"{name} の引数") for v in vals)
        if name in ("abs", "floor", "ceil", "round_half_up"):
            if len(vals) != 1:
                raise EvalError("EVL-01", path, f"{name} は引数を1つ取ります")
            x = need_num(vals[0], path, f"{name} の引数")
            return {"abs": abs(x), "floor": Fraction(math.floor(x)), "ceil": Fraction(math.ceil(x)),
                    "round_half_up": Fraction(math.floor(x + Fraction(1, 2)))}[name]
        if name == "years_since":
            if len(vals) != 1:
                raise EvalError("EVL-01", path, "years_since は引数を1つ取ります")
            return years_since(vals[0], env, path)
        raise EvalError("EVL-02", path, f"関数「{name}」は定義されていません")
    raise EvalError("EVL-01", path, f"評価できない式です: {ast}")


def eval_expr(src, env, path):
    return ev(parse_expr(src, path), env, path)


# ================================================================== 値の変換・テンプレート
def to_json(v, path):
    if isinstance(v, bool) or isinstance(v, str):
        return v
    if is_num(v):
        if v.denominator == 1:
            return int(v)
        d = v.denominator
        for p in (2, 5):
            while d % p == 0:
                d //= p
        if d != 1:
            raise EvalError("EVL-03", path, f"結果 {v} は有限小数になりません（丸める場合は floor などを使ってください）")
        return float(v)
    raise EvalError("EVL-03", path, f"式の結果 {v!r} は値として使えません")


def to_env(v):
    if isinstance(v, bool) or v is None or isinstance(v, str):
        return v
    if isinstance(v, int):
        return Fraction(v)
    if isinstance(v, float):
        return Fraction(repr(v))
    if isinstance(v, dict):
        return {k: to_env(x) for k, x in v.items()}
    if isinstance(v, list):
        return [to_env(x) for x in v]
    return v


FMT = re.compile(r"^0?\d+$")


def render(s, env, path):
    """テンプレート: {式} と {式:書式}。{{ と }} は波括弧そのもの。"""
    if "{" not in s and "}" not in s:
        return s
    out, i = [], 0
    while i < len(s):
        c = s[i]
        if s.startswith("{{", i):
            out.append("{")
            i += 2
        elif s.startswith("}}", i):
            out.append("}")
            i += 2
        elif c == "{":
            j = s.find("}", i)
            if j < 0:
                raise EvalError("EVL-07", path, f"テンプレート「{s}」の波括弧が閉じていません")
            inner = s[i + 1:j]
            fmt = None
            if ":" in inner:
                inner, fmt = inner.rsplit(":", 1)
                if not FMT.match(fmt):
                    raise EvalError("EVL-07", path, f"テンプレート「{s}」の書式「{fmt}」は使えません（例: 02）")
            v = eval_expr(inner, env, path)
            if is_num(v):
                if v.denominator != 1:
                    raise EvalError("EVL-03", path, f"テンプレートに入る数 {v} が整数ではありません")
                out.append(format(int(v), fmt or ""))
            elif isinstance(v, str) and fmt is None:
                out.append(v)
            else:
                raise EvalError("EVL-03", path, f"テンプレートに入れられるのは整数か文字列です（{v!r}）")
            i = j + 1
        elif c == "}":
            raise EvalError("EVL-07", path, f"テンプレート「{s}」に対応しない }} があります")
        else:
            out.append(c)
            i += 1
    return "".join(out)


# ================================================================== 展開
class Evaluator:
    def __init__(self, src_path: Path, overrides: dict | None = None):
        self.src_path = src_path
        self.raw = src_path.read_bytes()
        self.doc = yaml.safe_load(self.raw.decode("utf-8"))
        self.overrides = overrides or {}
        self.count = 0
        self.components: dict[str, dict] = {}
        self.import_hashes: dict[str, str] = {}

    # ---------------------------------------------------------- パラメータ
    def eval_params(self):
        P = self.doc.get("params", {}) or {}
        for k in list(P) + list(self.overrides):
            if k in ("unit", "building") or not re.match(r"^[a-z_][a-z0-9_]*$", k):
                raise EvalError("EVL-12", ["params", k], f"パラメータ名「{k}」は使えません（unit・building は予約語）")
        for k in self.overrides:
            if k not in P:
                raise EvalError("EVL-02", ["params", k], f"指定したパラメータ「{k}」は記述にありません")
        spec = {}
        for k, v in P.items():
            choices = None
            if isinstance(v, dict):
                if set(v) - {"choices", "value"} or "value" not in v:
                    raise EvalError("EVL-12", ["params", k], "選択肢付きのパラメータは {choices: [...], value: 値} で書きます")
                choices, v = v.get("choices"), v["value"]
            if k in self.overrides:
                v = self.overrides[k]
            spec[k] = (v, choices)
        deps = {}
        for k, (v, _) in spec.items():
            deps[k] = {n.split(".")[0] for n in names_in(parse_expr(v[1:], ["params", k]))} & set(spec) \
                if isinstance(v, str) and v.startswith("=") else set()
        env, done, visiting = {}, set(), []

        def visit(k):
            if k in done:
                return
            if k in visiting:
                raise EvalError("EVL-04", ["params", k], f"パラメータの参照が循環しています: {' → '.join(visiting + [k])}")
            visiting.append(k)
            for d in sorted(deps[k]):
                visit(d)
            visiting.pop()
            v, choices = spec[k]
            val = eval_expr(v[1:], env, ["params", k]) if isinstance(v, str) and v.startswith("=") else to_env(v)
            if choices is not None and val not in [to_env(c) for c in choices]:
                raise EvalError("EVL-14", ["params", k], f"値 {to_json(val, [k]) if not isinstance(val, dict) else val!r} は選択肢 {choices} にありません")
            env[k] = val
            done.add(k)
        for k in sorted(spec):
            visit(k)
        self.params = env
        return env

    # ---------------------------------------------------------- 部品・外部ライブラリ
    def load_components(self):
        for alias, imp in (self.doc.get("imports") or {}).items():
            p = (self.src_path.parent / imp["path"]).resolve()
            if not p.exists():
                raise EvalError("EVL-09", ["imports", alias], f"ライブラリ {imp['path']} がありません")
            h = hashlib.sha256(p.read_bytes()).hexdigest()
            if h != imp.get("sha256"):
                raise EvalError("EVL-09", ["imports", alias], f"ライブラリ {imp['path']} の SHA-256 が一致しません（実際: {h}）")
            lib = yaml.safe_load(p.read_text(encoding="utf-8"))
            if lib.get("madori_library") != "1.0":
                raise EvalError("EVL-09", ["imports", alias], "ライブラリには madori_library: \"1.0\" が必要です")
            self.import_hashes[alias] = h
            for name, c in (lib.get("components") or {}).items():
                self.components[f"{alias}.{name}"] = {"def": c, "ns": alias}
        for name, c in (self.doc.get("components") or {}).items():
            if not ID_RE.match(name):
                raise EvalError("EVL-12", ["components", name], f"部品名「{name}」は英小文字・数字・_ で書きます")
            self.components[name] = {"def": c, "ns": None}

    def expand_include(self, inc, env, path, stack):
        name = self.walk(inc["component"], env, path + ["component"], "component")
        if not isinstance(name, str):
            raise EvalError("EVL-03", path, "component には部品名を書きます")
        ns = stack[-1][1] if stack else None
        full = f"{ns}.{name}" if ns and "." not in name else name
        if full not in self.components:
            raise EvalError("EVL-08", path, f"部品「{name}」がありません")
        if full in [s[0] for s in stack]:
            raise EvalError("EVL-08", path, f"部品の取り込みが循環しています: {' → '.join([s[0] for s in stack] + [full])}")
        comp = self.components[full]
        cdef = comp["def"]
        as_ = self.walk(inc["as"], env, path + ["as"], "as")
        if not isinstance(as_, str) or not ID_RE.match(as_):
            raise EvalError("EVL-03", path + ["as"], f"as「{as_}」は英小文字で始まる id にしてください")
        declared = cdef.get("params") or {}
        given = inc.get("params") or {}
        for k in given:
            if k not in declared:
                raise EvalError("EVL-08", path + ["params", k], f"部品「{name}」にパラメータ「{k}」はありません")
        cenv = {} if comp["ns"] else dict(self.params)
        for k, d in declared.items():
            if k in given:
                cenv[k] = to_env(self.walk(given[k], env, path + ["params", k], k))
            elif isinstance(d, dict) and "default" in d:
                cenv[k] = to_env(self.walk(d["default"], cenv, ["components", name, "params", k], k))
            else:
                raise EvalError("EVL-08", path + ["params"], f"部品「{name}」のパラメータ「{k}」が指定されていません")
        for k in cdef:
            if k not in ("params", "nodes", "include", *PLANE_LISTS):
                raise EvalError("EVL-12", ["components", name, k], f"部品に「{k}」は書けません")
        body = {k: cdef[k] for k in ("nodes", "include", *PLANE_LISTS) if k in cdef}
        frag = self.walk_plane(body, cenv, ["components", name], stack + [(full, comp["ns"] or ns)])
        frag = self.rename(frag, as_ + "_")
        at = self.walk(inc.get("at", [0, 0]), env, path + ["at"], "at")
        rot = self.walk(inc.get("rotation_deg", 0), env, path + ["rotation_deg"], "rotation_deg")
        mir = self.walk(inc.get("mirror", False), env, path + ["mirror"], "mirror")
        if rot not in (0, 90, 180, 270) or not all(isinstance(x, int) for x in at) or not isinstance(mir, bool):
            raise EvalError("EVL-03", path, "at は整数の座標、rotation_deg は 0/90/180/270、mirror は真偽値です")
        return self.transform(frag, at, rot, mir)

    @staticmethod
    def rename(frag, prefix):
        local = set(frag.get("nodes", {}))
        for k in PLANE_LISTS:
            for el in frag.get(k, []):
                local.add(el["id"])
                for c in el.get("spec", {}).get("circuits", []):
                    local.add(c["id"])
                if "group" in el:
                    local.add(el["group"])

        def fix(x, key):
            if isinstance(x, dict):
                out = {}
                for k, v in x.items():
                    nk = prefix + k if key in MAP_KEY_FIELDS and k in local else k
                    if k == "id" and isinstance(v, str) and v in local:
                        out[nk] = prefix + v
                    elif k == "group" and isinstance(v, str) and v in local:
                        out[nk] = prefix + v
                    else:
                        out[nk] = fix(v, k)
                return out
            if isinstance(x, list):
                return [fix(v, key) for v in x]
            if isinstance(x, str) and key in REFS and x in local:
                return prefix + x
            return x
        return fix(frag, None)

    @staticmethod
    def transform(frag, at, rot, mirror):
        def tp(p):
            x, y = p
            if mirror:
                x = -x
            for _ in range(rot // 90):
                x, y = -y, x
            return [x + at[0], y + at[1]]

        def tdeg(a):
            if mirror:
                a = 180 - a
            return (a + rot) % 360
        frag["nodes"] = {k: tp(v) for k, v in frag.get("nodes", {}).items()}
        for e in frag.get("edges", []):
            if "arc" in e and mirror:
                e["arc"]["sagitta_mm"] = -e["arc"]["sagitta_mm"]
        for f in frag.get("fixtures", []):
            f["center"] = tp(f["center"])
            f["front_deg"] = tdeg(f["front_deg"])
        for q in frag.get("equipment", []):
            if "at" in q.get("mount", {}):
                q["mount"]["at"] = tp(q["mount"]["at"])
        for s in frag.get("spaces", []):
            run = s.get("spec", {}).get("run")
            if run:
                run["from"], run["to"] = tp(run["from"]), tp(run["to"])
        return frag

    # ---------------------------------------------------------- 走査
    def walk_plane(self, node, env, path, stack):
        """レベル・部品の本体: 自分の要素を展開したあと、include の結果を同じ集合に加える。"""
        incs = node.get("include", [])
        body = {k: v for k, v in node.items() if k != "include"}
        out = self.walk(body, env, path, None, plane=True)
        if isinstance(out.get("nodes"), list):
            out["nodes"] = self.nodes_from_list(out["nodes"], path + ["nodes"])
        for inc, ienv, ipath in self.items(incs, env, path + ["include"]):
            frag = self.expand_include(inc, ienv, ipath, stack)
            for k, v in frag.get("nodes", {}).items():
                if k in out.setdefault("nodes", {}):
                    raise EvalError("EVL-17", ipath, f"取り込んだノード「{k}」の id が重複しています")
                out["nodes"][k] = v
            for k in PLANE_LISTS:
                if frag.get(k):
                    out.setdefault(k, []).extend(frag[k])
        return out

    @staticmethod
    def nodes_from_list(lst, path):
        out = {}
        for n in lst:
            if not isinstance(n, dict) or set(n) != {"id", "at"}:
                raise EvalError("EVL-12", path, "ノードの配列は {id, at} の形で書きます")
            if n["id"] in out:
                raise EvalError("EVL-17", path, f"展開したノードの id「{n['id']}」が重複しています")
            out[n["id"]] = n["at"]
        return out

    def ranges(self, rep, env, path):
        specs = rep if isinstance(rep, list) else [rep]
        envs = [dict(env)]
        for sp in specs:
            if not isinstance(sp, dict) or len(sp) != 1:
                raise EvalError("EVL-12", path, "repeat は {変数: 範囲} か、その配列で書きます（1つの対応に変数は1つ）")
            (var, rng), = sp.items()
            if not isinstance(var, str):
                raise EvalError("EVL-12", path, f"繰り返しの変数名が文字列として読めません（{var!r}）。YAML 1.1 で真偽値になる y/n/yes/no/on/off などは使えません")
            if var in ("unit", "building") or not re.match(r"^[a-z_][a-z0-9_]*$", var):
                raise EvalError("EVL-12", path, f"繰り返しの変数名「{var}」は使えません")
            new = []
            for e in envs:
                if isinstance(rng, list):
                    vals = [to_env(self.walk(x, e, path, var)) for x in rng]
                else:
                    m = re.fullmatch(r"\s*(.+?)\s*\.\.\s*(.+?)\s*", str(rng))
                    if not m:
                        raise EvalError("EVL-06", path, f"範囲「{rng}」は「始め..終わり」か値の配列で書きます")
                    lo = eval_expr(m[1], e, path)
                    hi = eval_expr(m[2], e, path)
                    if not (is_num(lo) and is_num(hi) and lo.denominator == 1 and hi.denominator == 1):
                        raise EvalError("EVL-06", path, f"範囲「{rng}」の両端は整数です")
                    vals = [Fraction(i) for i in range(int(lo), int(hi) + 1)]
                for v in vals:
                    new.append({**e, var: v})
                    if len(new) > MAX_ITEMS:
                        raise EvalError("EVL-06", path, f"繰り返しで作る要素が上限 {MAX_ITEMS} を超えます")
            envs = new
        return envs

    def items(self, lst, env, path):
        """リストの要素を、repeat・when を解決しながら (要素, 環境, パス) で返す。"""
        for i, item in enumerate(lst):
            if isinstance(item, dict) and GEN_KEYS & set(item):
                body = {k: v for k, v in item.items() if k not in GEN_KEYS}
                envs = self.ranges(item["repeat"], env, path + [i, "repeat"]) if "repeat" in item else [env]
                for e in envs:
                    if "when" in item:
                        c = self.walk(item["when"], e, path + [i, "when"], "when")
                        if not isinstance(c, bool):
                            raise EvalError("EVL-03", path + [i, "when"], f"when は真偽値です（{c!r}）")
                        if not c:
                            continue
                    self.count += 1
                    if self.count > MAX_ITEMS:
                        raise EvalError("EVL-06", path, f"展開する要素が上限 {MAX_ITEMS} を超えます")
                    yield body, e, path + [i]
            else:
                yield item, env, path + [i]

    def cases(self, node, env, path, key):
        lst = node["cases"]
        if not isinstance(lst, list) or not lst or "else" not in lst[-1] or any("else" in c for c in lst[:-1]):
            raise EvalError("EVL-05", path, "cases は {when, then} を並べ、最後に {else} を1つだけ書きます")
        for i, c in enumerate(lst[:-1]):
            if set(c) != {"when", "then"}:
                raise EvalError("EVL-05", path + ["cases", i], "cases の各項目は {when, then} です")
            w = self.walk(c["when"], env, path + ["cases", i, "when"], "when")
            if not isinstance(w, bool):
                raise EvalError("EVL-03", path + ["cases", i, "when"], f"when は真偽値です（{w!r}）")
            if w:
                return self.walk(c["then"], env, path + ["cases", i, "then"], key)
        return self.walk(lst[-1]["else"], env, path + ["cases", len(lst) - 1, "else"], key)

    def walk(self, node, env, path, key, plane=False):
        if isinstance(node, dict):
            if "cases" in node:
                if set(node) != {"cases"}:
                    raise EvalError("EVL-12", path, "cases は単独で書きます")
                return self.cases(node, env, path, key)
            for k in node:
                if k in GEN_KEYS:
                    raise EvalError("EVL-12", path + [k], f"{k} はリストの要素にだけ書けます")
                if k == "include" and not plane:
                    raise EvalError("EVL-12", path + [k], "include はレベルと部品の本体にだけ書けます")
                if k in ("params", "components", "imports", "rules") and path:
                    raise EvalError("EVL-12", path + [k], f"{k} は文書の一番上にだけ書けます")
            out = {}
            for k, v in node.items():
                if not isinstance(k, str):
                    raise EvalError("EVL-12", path, f"キー {k!r} が文字列として読めません。YAML 1.1 で真偽値・数になる y/n/yes/no/on/off などは引用符で囲んでください")
                if k == "ext":
                    out[k] = copy.deepcopy(v)          # 拡張領域は評価しない
                    continue
                nk = render(k, env, path + [k]) if key in MAP_KEY_FIELDS else k
                if k in ("levels", "floors") and isinstance(v, list):
                    out[nk] = [self.walk_plane(x, e, p, []) for x, e, p in self.items(v, env, path + [k])]
                    continue
                out[nk] = self.walk(v, env, path + [k], k)
            return out
        if isinstance(node, list):
            return [self.walk(x, e, p, key) for x, e, p in self.items(node, env, path)]
        if isinstance(node, str):
            if key in TEXT:
                return render(node, env, path)
            if node.startswith("="):
                return to_json(eval_expr(node[1:], env, path), path)
            return render(node, env, path)
        return node

    # ---------------------------------------------------------- 規則
    FACT_DEPS = {
        "unit.corner": {"nodes", "edges", "spaces", "placement"},
        "unit.top_floor": {"levels", "placement"}, "unit.floor": {"levels", "placement"},
        "unit.facing": {"nodes", "edges", "spaces", "openings"},
        "unit.floor_area_mm2": {"nodes", "edges", "spaces"}, "unit.layout": {"nodes", "edges", "spaces"},
        "unit.room_number": set(), "unit.mirror": set(), "unit.type": set(),
        "building.floors_above": set(), "building.kind": set(),
    }
    RULE_WRITES = {"equipment", "fixtures", "openings"}

    def apply_rules(self, doc):
        rules = self.doc.get("rules") or []
        if not rules:
            return doc, {}
        import build as B
        from validate import validate
        for i, r in enumerate(rules):
            if set(r) - {"id", "when", "add"} or not {"id", "when", "add"} <= set(r) or not ID_RE.match(str(r["id"])):
                raise EvalError("EVL-12", ["rules", i], "規則は {id, when, add} で書きます（id は英小文字で始まる）")
            if not (isinstance(r["when"], str) and r["when"].startswith("=")):
                raise EvalError("EVL-12", ["rules", i, "when"], "規則の when は式（= で始まる）で書きます")
            used = names_in(parse_expr(r["when"][1:], ["rules", i, "when"]))
            for n in used:
                if n.split(".")[0] in ("unit", "building") and n not in self.FACT_DEPS:
                    raise EvalError("EVL-02", ["rules", i, "when"], f"規則の条件で使える値に「{n}」はありません")
            reads = set().union(*[self.FACT_DEPS.get(n, set()) for n in used])
            for j, a in enumerate(r["add"]):
                writes = set(a) - {"level"}
                if writes - self.RULE_WRITES or "level" not in a:
                    raise EvalError("EVL-12", ["rules", i, "add", j], f"規則で追加できるのは {sorted(self.RULE_WRITES)} で、level が必要です")
                clash = writes & reads
                if clash:
                    raise EvalError("EVL-10", ["rules", i], f"条件が読む値（{sorted(used)}）の計算に使う {sorted(clash)} を追加しています")
                for s in re.findall(r'"=([^"]*)"|=(\S[^\n]*)', yaml.safe_dump(a, allow_unicode=True)):
                    expr = s[0] or s[1]
                    if re.search(r"\b(unit|building)\.", expr):
                        raise EvalError("EVL-13", ["rules", i, "add", j], "規則が追加する内容は、unit・building の値を参照できません")
        pre = copy.deepcopy(doc)
        rep = validate(copy.deepcopy(pre))
        if rep.errors:
            raise EvalError("EVL-16", ["rules"], "規則を適用する前の展開結果が検証を通りません: " +
                            "; ".join(f"{c} {m}" for _, c, m in rep.errors[:3]))
        res = B.build(copy.deepcopy(pre), "評価中")
        facts = {}
        for u in res["units"]:
            facts[u["unit"]] = {"corner": u["corner"]["value"], "top_floor": u["floors"]["top_floor"],
                                "floor": Fraction(u["floors"]["storeys"][0]["number"]) if u["floors"]["storeys"] else None,
                                "facing": u["facing"]["dir8"] if u["facing"] else None,
                                "floor_area_mm2": Fraction(u["area"]["floor_area_mm2"]), "layout": u["layout"]["code"],
                                "room_number": u.get("room_number"), "mirror": u["mirror"], "type": u["type"]}
        applied = {r["id"]: [] for r in rules}
        for b in doc["buildings"]:
            types = {t["id"]: t for t in b["unit_types"]}
            new_types, used_new = {}, set()
            benv = {"floors_above": Fraction(b["floors_above"]), "kind": b["kind"]}
            for u in b["units"]:
                env = {**self.params, "unit": facts[u["id"]], "building": benv}
                hits = [r for i, r in enumerate(rules)
                        if need_bool(eval_expr(r["when"][1:], env, ["rules", i, "when"]), ["rules", i, "when"], "規則の条件")]
                if not hits:
                    continue
                for r in hits:
                    applied[r["id"]].append(u["id"])
                key = (u["type"], tuple(r["id"] for r in hits))
                if key not in new_types:
                    t = copy.deepcopy(types[u["type"]])
                    t["id"] = "__".join([u["type"], *key[1]])
                    if t["id"] in types:
                        raise EvalError("EVL-12", ["rules"], f"規則で作る間取りタイプの id「{t['id']}」が、書かれた id と重なります（__ を含む id は評価器が使います）")
                    lv = {x["id"]: x for x in t["levels"]}
                    for r in hits:
                        for j, a in enumerate(r["add"]):
                            ri = rules.index(r)
                            add = self.walk(a, self.params, ["rules", ri, "add", j], None)
                            if add["level"] not in lv:
                                raise EvalError("EVL-02", ["rules", ri, "add", j, "level"], f"レベル「{add['level']}」がありません")
                            for k in self.RULE_WRITES:
                                lv[add["level"]].setdefault(k, []).extend(add.get(k, []))
                    new_types[key] = t
                u["type"] = new_types[key]["id"]
                used_new.add(key[0])
            still = {u["type"] for u in b["units"]}
            b["unit_types"] = [t for t in b["unit_types"] if t["id"] in still or t["id"] not in used_new] + list(new_types.values())
        return doc, applied

    # ---------------------------------------------------------- 全体
    def run(self):
        for k in self.doc:
            if k not in ("madori", "listing", "site", "buildings", "params", "components", "imports", "rules", "provenance"):
                raise EvalError("EVL-12", [k], f"文書の一番上に「{k}」は書けません")
        env = self.eval_params()
        self.load_components()
        body = {k: v for k, v in self.doc.items() if k not in ("params", "components", "imports", "rules", "provenance")}
        out = self.walk(body, env, [], None)
        out, applied = self.apply_rules(out)
        out["provenance"] = {
            "evaluator": EVALUATOR, "source_sha256": hashlib.sha256(self.raw).hexdigest(),
            "params": {k: (to_json(v, ["params", k]) if not isinstance(v, (dict, list)) else v) for k, v in env.items()},
            **({"imports": self.import_hashes} if self.import_hashes else {}),
            **({"rules_applied": applied} if applied else {}),
        }
        return out


# ================================================================== 変更文書
def find_target(doc, addr, path):
    """「id」(文書スコープ) か「スコープのid/要素のid」(間取りタイプ・建物の階の中) で要素を探す。"""
    if "/" in addr:
        scope, eid = addr.split("/", 1)
    else:
        scope, eid = None, addr
    hits = []

    def scan(container, in_scope):
        if isinstance(container, dict):
            if container.get("id") == eid and in_scope:
                hits.append(container)
            for k, v in container.items():
                if k == "unit_types" or k == "floors":
                    for t in v:
                        scan(t, scope == t.get("id") if scope else False)
                        if scope is None and t.get("id") == eid:
                            hits.append(t)
                else:
                    scan(v, in_scope)
        elif isinstance(container, list):
            for x in container:
                scan(x, in_scope)
    scan(doc, scope is None)
    hits = [h for i, h in enumerate(hits) if all(h is not x for x in hits[:i])]
    if len(hits) != 1:
        raise EvalError("CHG-01", path, f"変更の対象「{addr}」が{'見つかりません' if not hits else '1つに決まりません'}")
    return hits[0]


def remove_element(doc, target):
    def rec(x):
        if isinstance(x, dict):
            for v in x.values():
                if rec(v):
                    return True
        elif isinstance(x, list):
            for i, v in enumerate(x):
                if v is target:
                    del x[i]
                    return True
                if rec(v):
                    return True
        return False
    return rec(doc)


def apply_changes(chg_path: Path):
    raw = chg_path.read_bytes()
    chg = yaml.safe_load(raw.decode("utf-8"))
    if chg.get("madori_changes") != "1.0":
        raise EvalError("CHG-01", [], "変更文書には madori_changes: \"1.0\" が必要です")
    base_p = (chg_path.parent / chg["base"]["path"]).resolve()
    h = hashlib.sha256(base_p.read_bytes()).hexdigest()
    if h != chg["base"]["sha256"]:
        raise EvalError("CHG-02", ["base"], f"基準 {chg['base']['path']} の SHA-256 が一致しません（実際: {h}）")
    doc = yaml.safe_load(base_p.read_text(encoding="utf-8"))
    for i, c in enumerate(chg["changes"]):
        P = ["changes", i]
        op = c.get("op")
        if op == "set":
            t = find_target(doc, c["target"], P)
            keys = str(c["path"]).split(".")
            cur = t
            for k in keys[:-1]:
                cur = cur[int(k)] if isinstance(cur, list) else cur.setdefault(k, {})
            if isinstance(cur, list):
                cur[int(keys[-1])] = c["value"]
            else:
                cur[keys[-1]] = c["value"]
        elif op == "remove":
            t = find_target(doc, c["target"], P)
            remove_element(doc, t)
        elif op == "replace":
            t = find_target(doc, c["target"], P)
            if c["value"].get("id") != t.get("id"):
                raise EvalError("CHG-03", P, "replace で id は変えられません")
            t.clear()
            t.update(c["value"])
        elif op == "add":
            parent = find_target(doc, c["parent"], P)
            parent.setdefault(c["collection"], []).append(c["value"])
        else:
            raise EvalError("CHG-01", P, f"op「{op}」はありません（set / add / remove / replace）")
    from validate import validate
    rep = validate(copy.deepcopy(doc))
    if rep.errors:
        raise EvalError("CHG-04", [], "変更を適用した結果が検証を通りません: " + "; ".join(f"{c} {m}" for _, c, m in rep.errors[:3]))
    prov = doc.setdefault("provenance", {"evaluator": EVALUATOR})
    prov["changes"] = prov.get("changes", []) + [hashlib.sha256(raw).hexdigest()]
    return doc


def dump_yaml(doc, path: Path, head: str):
    class D(yaml.SafeDumper):
        pass

    def flow(d, v):
        flat = all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in v) and len(v) <= 4
        return d.represent_sequence("tag:yaml.org,2002:seq", v, flow_style=flat)
    D.add_representer(list, flow)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(head + yaml.dump(doc, Dumper=D, allow_unicode=True, sort_keys=False, width=160), encoding="utf-8")


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    overrides = {}
    while "--param" in argv:
        i = argv.index("--param")
        k, v = argv[i + 1].split("=", 1)
        overrides[k] = yaml.safe_load(v)
        del argv[i:i + 2]
    try:
        if argv and argv[0] == "--changes":
            src = Path(argv[1])
            out = Path(argv[2]) if len(argv) > 2 else src.parent / "build" / (src.stem.replace(".changes", "") + ".resolved.yaml")
            doc = apply_changes(src)
            dump_yaml(doc, out, f"# {src.name} を適用した展開結果（評価器が生成。手で編集しない）\n")
        else:
            src = Path(argv[0])
            out = Path(argv[1]) if len(argv) > 1 else src.parent / "build" / (src.stem.replace(".src", "") + ".resolved.yaml")
            doc = Evaluator(src, overrides).run()
            dump_yaml(doc, out, f"# {src.name} の展開結果（評価器が生成。手で編集しない）\n")
    except EvalError as e:
        print(f"評価エラー: {e}", file=sys.stderr)
        return 1
    print(f"→ {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
