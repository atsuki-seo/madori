#!/usr/bin/env python3
from __future__ import annotations

import copy
import datetime
import hashlib
import importlib
import json
import linecache
import math
import os
import pathlib
import random
import re
import shutil
import subprocess
import sys
import tempfile
import types
from fractions import Fraction
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
SPEC = ROOT / "spec"
CONF = ROOT / "conformance"
FIXTURES = CONF / "fixtures"
CASES_DIR = CONF / "cases"

SUITES = ("test_eval", "test_rules", "test_build")
SEED = 20261218
DEFAULT_ARC_TOL = 0.5
MAX_INT = 2 ** 53
SIZE_LIMIT = 20 * 1024 * 1024

# Measured on the first export; a lower count means a wrapper or a reference test stopped reaching an entry point.
MIN_RECORDED = {
    ("test_eval", "changes"): 6,
    ("test_eval", "evaluate"): 40,
    ("test_eval", "expr"): 27,
    ("test_eval", "render"): 5,
    ("test_eval", "rename"): 1,
    ("test_eval", "to_json"): 3,
    ("test_eval", "transform"): 1,
    ("test_eval", "validate"): 2,
    ("test_rules", "validate"): 84,
    ("test_build", "build"): 9,
    ("test_build", "geom_edge_points"): 1,
    ("test_build", "geom_offset"): 1,
}

# SPEC 3.6 tolerances for the double-precision rounding check (D9), in the unit of the rounded value.
SITE_TOLERANCE = {
    "area_mm2": "1e-6",
    "inner_area_mm2": "1e-6",
    "bearing_tenths": "1e-8",
    "exposure_bearing_deg": "1e-9",
    "exposure_length_mm": "1e-6",
    "dir8_deg": "1e-9",
    "other": "1e-6",
}
EXACT_EPS = "1e-40"


class Scrubber:
    def __init__(self, roots):
        self.roots = sorted((str(r) for r in roots), key=len, reverse=True)

    def __call__(self, s):
        for r in self.roots:
            s = re.sub(re.escape(r) + r"(/[^\s'\"]*)?", "<tmp>", s)
        return s


def enc(v):
    if v is None or isinstance(v, (bool, str)):
        return v
    if isinstance(v, int):
        return v if -MAX_INT <= v <= MAX_INT else {"$int": str(v)}
    if isinstance(v, float):
        if v != v or v in (float("inf"), float("-inf")):
            raise ValueError(f"non-finite float {v!r}")
        return v
    if isinstance(v, Fraction):
        return {"$frac": f"{v.numerator}/{v.denominator}"}
    if isinstance(v, datetime.datetime):
        return {"$datetime": v.isoformat()}
    if isinstance(v, datetime.date):
        return {"$date": v.isoformat()}
    if isinstance(v, (list, tuple)):
        return [enc(x) for x in v]
    if isinstance(v, dict):
        out = {}
        for k, x in v.items():
            if not isinstance(k, str):
                raise ValueError(f"non-string key {k!r}")
            if k.startswith("$"):
                raise ValueError(f"key {k!r} collides with the $-encoding")
            out[k] = enc(x)
        return out
    raise ValueError(f"cannot encode {type(v).__name__}: {v!r}")


def dumps(v):
    return json.dumps(v, ensure_ascii=False, sort_keys=True, allow_nan=False)


def param_raw(v):
    if isinstance(v, str) and yaml.safe_load(v) == v:
        return v
    raw = yaml.safe_dump(v, default_flow_style=True, allow_unicode=True).strip()
    raw = raw[:-4].strip() if raw.endswith("\n...") else raw
    if yaml.safe_load(raw) != v:
        raise ValueError(f"parameter value {v!r} has no raw form")
    return raw


def load_mp_geom(tools):
    from mpmath import mp, mpf

    mp.dps = 50
    eps = mpf(EXACT_EPS)

    def m(x):
        return x if isinstance(x, type(mp.pi)) else mpf(repr(x)) if isinstance(x, float) else mpf(x)

    shim = types.SimpleNamespace(
        pi=mp.pi,
        hypot=lambda x, y: mp.sqrt(m(x) ** 2 + m(y) ** 2),
        asin=lambda x: mp.asin(m(x)), acos=lambda x: mp.acos(m(x)),
        atan2=lambda y, x: mp.atan2(m(y), m(x)),
        cos=lambda x: mp.cos(m(x)), sin=lambda x: mp.sin(m(x)), sqrt=lambda x: mp.sqrt(m(x)),
        floor=lambda x: int(mp.floor(m(x))), ceil=lambda x: int(mp.ceil(m(x))),
        copysign=lambda a, b: abs(m(a)) if m(b) >= 0 else -abs(m(a)),
        degrees=lambda x: m(x) * 180 / mp.pi, radians=lambda x: m(x) * mp.pi / 180,
        dist=lambda p, q: mp.sqrt(sum((m(a) - m(b)) ** 2 for a, b in zip(p, q))),
    )
    mod = types.ModuleType("geom_mp")
    path = tools / "geom.py"
    exec(compile(path.read_text(encoding="utf-8"), str(path), "exec"), mod.__dict__)
    mod.math = shim
    mod.sites = None
    orig_offset = mod.offset_ring_area

    def call_text(frame):
        # Two rounding calls share one source line in build.py, so the column range of the call decides.
        start, end, col, end_col = list(frame.f_code.co_positions())[frame.f_lasti // 2]
        lines = [linecache.getline(frame.f_code.co_filename, n) for n in range(start, end + 1)]
        if len(lines) == 1:
            return lines[0][col:end_col]
        return lines[0][col:] + "".join(lines[1:-1]) + lines[-1][:end_col]

    def classify(frame):
        code = frame.f_code.co_name
        line = call_text(frame)
        if code == "space_area_mm2":
            return "area_mm2"
        if code == "inner_area_mm2":
            return "inner_area_mm2"
        if "br * 10" in line:
            return "bearing_tenths"
        if "true_bearing" in line:
            return "exposure_bearing_deg"
        if "round_half_up(L)" in line:
            return "exposure_length_mm"
        return "other"

    def round_half_up(v):
        v = m(v)
        if mod.sites is not None:
            mod.sites.append((classify(sys._getframe(1)), v, abs(v - mp.floor(v) - mpf("0.5"))))
        return int(mp.floor(v + mpf("0.5")))

    def dir8(b):
        b = m(b) % 360
        if mod.sites is not None:
            mod.sites.append(("dir8_deg", b, min(abs(b - (mpf("22.5") + 45 * k)) for k in range(8))))
        return mod.DIR8[int(mp.floor(((b + mpf("22.5")) % 360) / 45))]

    def bearing(v, north_deg):
        return (mp.degrees(mp.atan2(m(v[0]), m(v[1]))) - m(north_deg)) % 360

    def offset_ring_area(steps, interior_left):
        area, outline = orig_offset(steps, interior_left)
        return area, [(float(x), float(y)) for x, y in outline]

    mod.round_half_up, mod.dir8, mod.bearing, mod.offset_ring_area = round_half_up, dir8, bearing, offset_ring_area
    mod.margin_half = lambda v: abs(m(v) - mp.floor(m(v)) - mpf("0.5"))
    mod.mpf, mod.eps, mod.nstr = mpf, eps, lambda v, n: mp.nstr(v, n, min_fixed=-30, max_fixed=30)
    return mod


def correctly_rounded_math():
    import mpmath

    def rounded(f):
        def g(*a):
            with mpmath.workprec(300):
                return float(f(*(mpmath.mpf(x) for x in a)))
        return g

    shim = types.SimpleNamespace(**{k: getattr(math, k) for k in dir(math) if not k.startswith("_")})
    for name in ("sin", "cos", "asin", "acos", "atan2"):
        setattr(shim, name, rounded(getattr(mpmath, name)))
    return shim


def same_value(a, b):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        return a == b
    return type(a) is type(b) and a == b


def value_differences(ref, other, path=()):
    if isinstance(ref, list) and isinstance(other, list) and len(ref) == len(other):
        return [d for i, (r, o) in enumerate(zip(ref, other)) for d in value_differences(r, o, path + (i,))]
    if isinstance(ref, dict) and isinstance(other, dict) and ref.keys() == other.keys():
        return [d for k in ref for d in value_differences(ref[k], other[k], path + (k,))]
    return [] if same_value(ref, other) else [{"path": list(path), "value": other}]


def summarize_sites(mp_geom, sites, matches):
    eps = mp_geom.eps
    exact = [s for s in sites if s[2] < eps]
    rest = [s for s in sites if s[2] >= eps]
    near = [{"site": name, "exact": mp_geom.nstr(v, 30), "margin": mp_geom.nstr(mg, 6)}
            for name, v, mg in rest if mg < mp_geom.mpf(SITE_TOLERANCE[name])]
    return {
        "sites": len(sites),
        "exact_boundary_sites": len(exact),
        "min_margin": mp_geom.nstr(min(s[2] for s in rest), 6) if rest else None,
        "near": near,
        "reference_matches_exact": matches,
    }


class Recorder:
    def __init__(self, mods, scrub):
        self.E, self.V, self.B, self.G = mods
        self.scrub = scrub
        self.depth = 0
        self.reads = None
        self.records = []
        self.seen = set()
        self.origin = None
        self.title = None
        self.name = None
        self.claims = None
        self.test_file = None
        self.test_lines = None
        self.per_case_titles = None
        self.default_P = copy.deepcopy(self.B.P)
        self.mp_geom = load_mp_geom(Path(self.G.__file__).resolve().parent)
        self.cr_math = correctly_rounded_math()

    def context(self):
        if self.test_file is None:
            return self.title, None
        f, outer, in_new_codes = sys._getframe(), None, False
        while f is not None:
            if f.f_code.co_filename == self.test_file:
                outer = f
                in_new_codes |= f.f_code.co_name == "new_codes"
            f = f.f_back
        if outer is None:
            return None, None
        site = f"{Path(self.test_file).name}:{outer.f_lineno}"
        if self.per_case_titles is not None:
            return (self.title if in_new_codes else "base document"), site
        for line in self.test_lines[outer.f_lineno - 1: outer.f_lineno + 11]:
            mm = re.search(r'expect_err\("([^"]+)",\s*f?"([^"]*)"', line)
            if mm:
                return f"{mm[1]} {mm[2]}", site
            mm = re.search(r'check\(\s*f?"([^"]*)"', line)
            if mm:
                return mm[1], site
        return None, site

    def note_read(self, path, data):
        if self.reads is not None:
            self.reads[Path(path).resolve()] = data

    def add(self, kind, inp, expect, extra=None):
        key = dumps([kind, inp])
        if key in self.seen:
            return
        self.seen.add(key)
        title, site = self.context()
        rec = {"kind": kind, "origin": self.origin, "title": title}
        if site:
            rec["site"] = site
        if self.claims:
            rec["claims"] = self.claims
        if self.name:
            rec["name"] = self.name
        rec["input"] = inp
        rec["expect"] = expect
        if extra:
            rec.update(extra)
        self.records.append(rec)

    def error(self, e):
        if isinstance(e, self.E.EvalError):
            return {"kind": "eval", "code": e.code, "path": enc(list(e.path)), "message": self.scrub(e.msg)}
        if isinstance(e, SystemExit):
            return {"kind": "rejected", "message": self.scrub(str(e.code))}
        return {"kind": "crash", "exception": type(e).__name__, "message": self.scrub(str(e))}

    def wrap(self, kind, fn):
        def wrapper(*a, **k):
            return self.call(kind, fn, a, k)
        return wrapper

    def call(self, kind, fn, args, kwargs):
        if self.depth:
            return fn(*args, **kwargs)
        self.depth += 1
        exc, result = None, None
        try:
            pristine = (copy.deepcopy((args, kwargs))
                        if kind in ("validate", "build", "geom_offset", "geom_edge_points") else None)
            snap = PRE[kind](self, args, kwargs)
            self.reads = {} if kind in ("evaluate", "changes") else None
            try:
                result = fn(*args, **kwargs)
            except (Exception, SystemExit) as e:
                exc = e
            reads, self.reads = self.reads, None
            inp = POST[kind](self, snap, reads) if kind in POST else snap
            expect = {"error": self.error(exc)} if exc is not None else {"ok": OUT[kind](self, result)}
            extra = None
            if exc is None and kind in ("validate", "build") and self.G.ARC_TOL_MM != DEFAULT_ARC_TOL:
                if not self.same_at_default_tol(fn, pristine, expect):
                    inp["arc_tol_mm"] = self.G.ARC_TOL_MM
            if exc is None and kind == "build":
                extra = {"float_check": self.float_check_build(fn, pristine, expect)}
            if exc is None and kind == "geom_offset":
                extra = {"float_check": self.float_check_offset(pristine, result)}
            if exc is None and kind == "geom_edge_points":
                extra = {"float_check": {}}
            if exc is None and kind in ("build", "geom_offset", "geom_edge_points"):
                a, k = pristine
                extra["float_check"]["correctly_rounded"] = self.correctly_rounded(
                    lambda: OUT[kind](self, fn(*copy.deepcopy(a), **copy.deepcopy(k))), expect["ok"])
            self.add(kind, inp, expect, extra)
        finally:
            self.depth -= 1
        if exc is not None:
            raise exc
        return result

    def same_at_default_tol(self, fn, pristine, expect):
        tol, self.G.ARC_TOL_MM = self.G.ARC_TOL_MM, DEFAULT_ARC_TOL
        try:
            a, k = copy.deepcopy(pristine)
            kind = "validate" if fn.__name__ == "validate" else "build"
            return dumps({"ok": OUT[kind](self, fn(*a, **k))}) == dumps(expect)
        except (Exception, SystemExit):
            return False
        finally:
            self.G.ARC_TOL_MM = tol

    def float_check_build(self, fn, pristine, expect):
        B, V, mpg = self.B, self.V, self.mp_geom
        orig_derive, float_geom, orig_point = B.derive_unit, B.geom, B.Point

        def derive_mp(*a, **k):
            B.geom, V.geom, B.Point = mpg, mpg, lambda *c: orig_point(*[float(x) for x in (c[0] if len(c) == 1 else c)])
            try:
                return orig_derive(*a, **k)
            finally:
                B.geom, V.geom, B.Point = float_geom, float_geom, orig_point

        B.derive_unit, mpg.sites = derive_mp, []
        try:
            a, k = copy.deepcopy(pristine)
            got = {"ok": OUT["build"](self, fn(*a, **k))}
        finally:
            B.derive_unit, sites, mpg.sites = orig_derive, mpg.sites, None
        return summarize_sites(mpg, sites, dumps(got) == dumps(expect))

    def correctly_rounded(self, run, ref_ok):
        # glibc's sin, cos, asin, acos and atan2 miss the correctly rounded double for some arguments, and SPEC
        # 3.6 lets a conforming implementation differ there in the last unit, so record what the reference
        # algorithm gives with correctly rounded ones wherever that differs (plan D9).
        saved, self.G.math = self.G.math, self.cr_math
        try:
            return value_differences(ref_ok, run())
        finally:
            self.G.math = saved

    def float_check_offset(self, pristine, result):
        mpg = self.mp_geom
        (steps, interior_left), _ = pristine
        area = mpg.offset_ring_area(steps, interior_left)[0]
        sites = [("inner_area_mm2", abs(area), mpg.margin_half(abs(area)))]
        return summarize_sites(mpg, sites, mpg.round_half_up(abs(area)) == self.G.round_half_up(abs(result[0])))

    def float_check_ring(self, ring):
        mpg = self.mp_geom
        area = abs(mpg.ring_signed_area([((x, y), s) for x, y, s in ring]))
        float_area = abs(self.G.ring_signed_area([((x, y), s) for x, y, s in ring]))
        sites = [("area_mm2", area, mpg.margin_half(area))]
        return summarize_sites(mpg, sites, mpg.round_half_up(area) == self.G.round_half_up(float_area))


def files_input(entry, entry_raw, reads):
    base = entry.parent.resolve()
    files = {entry.name: entry_raw}
    for p, data in reads.items():
        rel = os.path.relpath(p, base).replace(os.sep, "/")
        files.setdefault(rel, data)
    out = {}
    for rel in [entry.name] + sorted(k for k in files if k != entry.name):
        try:
            out[rel] = files[rel].decode("utf-8")
        except UnicodeDecodeError:
            raise ValueError(f"{rel} is not UTF-8")
    return out


def pre_evaluate(rec, a, k):
    ev = a[0]
    return {"entry": Path(ev.src_path), "raw": ev.raw, "params": {n: param_raw(v) for n, v in ev.overrides.items()}}


def post_evaluate(rec, snap, reads):
    return {"entry": snap["entry"].name, "files": files_input(snap["entry"], snap["raw"], reads),
            "params": snap["params"]}


def pre_changes(rec, a, k):
    p = Path(a[0])
    return {"entry": p, "raw": p.read_bytes()}


def post_changes(rec, snap, reads):
    return {"entry": snap["entry"].name, "files": files_input(snap["entry"], snap["raw"], reads)}


def pre_build(rec, a, k):
    inp = {"doc": enc(a[0]), "source": a[1]}
    over = {n: copy.deepcopy(v) for n, v in rec.B.P.items() if rec.default_P.get(n) != v}
    if set(rec.B.P) != set(rec.default_P):
        raise ValueError("ruleset parameters were removed or added")
    if over:
        inp["ruleset_params"] = enc(over)
    return inp


def pre_edge_points(rec, a, k):
    sag = a[2] if len(a) > 2 else k.get("sagitta")
    return {"p": enc(list(a[0])), "q": enc(list(a[1])), "sagitta": enc(sag), "arc_tol_mm": rec.G.ARC_TOL_MM}


PRE = {
    "expr": lambda r, a, k: {"src": a[0], "env": enc(a[1]), "path": enc(list(a[2]))},
    "render": lambda r, a, k: {"template": a[0], "env": enc(a[1]), "path": enc(list(a[2]))},
    "to_json": lambda r, a, k: {"value": enc(a[0]), "path": enc(list(a[1]))},
    "rename": lambda r, a, k: {"fragment": enc(a[0]), "prefix": a[1]},
    "transform": lambda r, a, k: {"fragment": enc(a[0]), "at": enc(a[1]), "rotation_deg": enc(a[2]), "mirror": enc(a[3])},
    "evaluate": pre_evaluate,
    "changes": pre_changes,
    "validate": lambda r, a, k: {"doc": enc(a[0])},
    "build": pre_build,
    "geom_offset": lambda r, a, k: {"steps": enc(a[0]), "interior_left": a[1]},
    "geom_edge_points": pre_edge_points,
}
POST = {"evaluate": post_evaluate, "changes": post_changes}
OUT = {
    "expr": lambda r, v: enc(v),
    "render": lambda r, v: v,
    "to_json": lambda r, v: enc(v),
    "rename": lambda r, v: enc(v),
    "transform": lambda r, v: enc(v),
    "evaluate": lambda r, v: enc(v),
    "changes": lambda r, v: enc(v),
    "validate": lambda r, v: {"items": [[s, c, r.scrub(m)] for s, c, m in v.items]},
    "build": lambda r, v: enc(v),
    "geom_offset": lambda r, v: {"area": enc(v[0]), "outline": enc(v[1])},
    "geom_edge_points": lambda r, v: enc(v),
}


def setup_child(spec_dir, scrub):
    tools = spec_dir / "tools"
    sys.path.insert(0, str(spec_dir / "definitions"))
    sys.path.insert(0, str(tools))
    import evaluate as E
    import validate as V
    import build as B
    import geom as G
    rec = Recorder((E, V, B, G), scrub)
    for name, kind in (("eval_expr", "expr"), ("render", "render"), ("to_json", "to_json"),
                       ("apply_changes", "changes")):
        setattr(E, name, rec.wrap(kind, getattr(E, name)))
    E.Evaluator.run = rec.wrap("evaluate", E.Evaluator.run)
    E.Evaluator.rename = staticmethod(rec.wrap("rename", E.Evaluator.__dict__["rename"].__func__))
    E.Evaluator.transform = staticmethod(rec.wrap("transform", E.Evaluator.__dict__["transform"].__func__))
    V.validate = rec.wrap("validate", V.validate)
    B.build = rec.wrap("build", B.build)
    G.offset_ring_area = rec.wrap("geom_offset", G.offset_ring_area)
    G.edge_points = rec.wrap("geom_edge_points", G.edge_points)

    orig_rb, orig_rt = pathlib.Path.read_bytes, pathlib.Path.read_text

    def read_bytes(self):
        data = orig_rb(self)
        rec.note_read(self, data)
        return data

    def read_text(self, *a, **k):
        text = orig_rt(self, *a, **k)
        if rec.reads is not None:
            rec.note_read(self, orig_rb(self))
        return text

    pathlib.Path.read_bytes, pathlib.Path.read_text = read_bytes, read_text
    return rec


def child_record(suite, spec_dir, out, scrub):
    rec = setup_child(spec_dir, scrub)
    rec.origin = f"recorded:{suite}"
    rec.test_file = str(spec_dir / "tools" / f"{suite}.py")
    rec.test_lines = Path(rec.test_file).read_text(encoding="utf-8").splitlines()
    status = 0
    try:
        mod = importlib.import_module(suite)
        if suite == "test_rules":
            rec.per_case_titles = True

            def titled(code, title, fn):
                def run(d):
                    rec.title = f"{code} {title}"
                    return fn(d)
                return run
            mod.CASES[:] = [(c, t, titled(c, t, f)) for c, t, f in mod.CASES]
            mod.CASES2[:] = [(b, c, t, titled(c, t, f)) for b, c, t, f in mod.CASES2]
            mod.main()
    except SystemExit as e:
        status = e.code if isinstance(e.code, int) else (1 if e.code else 0)
    write_jsonl(out, rec.records)
    return status


def write_jsonl(out, records):
    with open(out, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False, allow_nan=False) + "\n")


def child_generate(spec_dir, out, scrub, work):
    rec = setup_child(spec_dir, scrub)
    gen_examples(rec, spec_dir / "examples")
    gen_random(rec)
    run_cases(rec, spec_dir, work)
    write_jsonl(out, rec.records)
    return 0


def attempt(fn, *a, **k):
    try:
        return fn(*a, **k)
    except (Exception, SystemExit):
        return None


def strip_prov(d):
    return {k: v for k, v in d.items() if k != "provenance"}


def gen_examples(rec, ex):
    E, V, B = rec.E, rec.V, rec.B
    rec.origin = "example"
    built = ex / "build"
    for p in sorted(ex.glob("*.yaml")):
        rec.title, rec.name = p.name, f"example-{p.name[:-5]}"
        if p.name.endswith(".changes.yaml"):
            got = E.apply_changes(p)
            want = yaml.safe_load((built / p.name.replace(".changes.yaml", ".resolved.yaml")).read_text(encoding="utf-8"))
            check_same(f"changes {p.name}", strip_prov(got), strip_prov(want))
        else:
            got = E.Evaluator(p).run()
            ref = built / p.name.replace(".src.yaml", ".resolved.yaml")
            want = yaml.safe_load((ref if p.name.endswith(".src.yaml") else p).read_text(encoding="utf-8"))
            check_same(f"evaluate {p.name}", strip_prov(got), strip_prov(want))
    docs = [p for p in sorted(ex.glob("*.yaml")) if not p.name.endswith((".src.yaml", ".changes.yaml"))]
    docs += sorted(built.glob("*.resolved.yaml"))
    for p in docs:
        tag = p.name[:-5] if p.parent == ex else f"build.{p.name[:-5]}"
        rec.title, rec.name = str(p.relative_to(ex)), f"example-{tag}"
        rep = V.validate(yaml.safe_load(p.read_text(encoding="utf-8")))
        if rep.errors:
            raise SystemExit(f"example {p.name} does not validate")
        res = B.build(yaml.safe_load(p.read_text(encoding="utf-8")), p.name)
        want = built / (p.name.replace(".resolved.yaml", ".yaml")[:-5] + ".build.yaml")
        check_same(f"build {p.name}", res, yaml.safe_load(want.read_text(encoding="utf-8")))
    rec.title = rec.name = None


def check_same(what, got, want):
    if dumps(enc(got)) != dumps(enc(want)):
        raise SystemExit(f"reference output for {what} differs from the bundled file")


EXPR_ENV = {"a": 7, "b": Fraction(-3, 2), "c": 0, "d": 2.5, "s": "ih", "t": True, "f": False, "u": None,
            "as_of": "2026-12-14", "obj": {"x": 3, "y": "gas"}}


def gen_expressions(rng, n):
    def lit(r):
        c = r.randrange(7)
        if c == 0:
            return str(r.randrange(0, 50))
        if c == 1:
            return f"{r.randrange(0, 20)}.{r.randrange(0, 100):02d}"
        if c == 2:
            return r.choice(["a", "b", "c", "d"])
        if c == 3:
            return "obj.x"
        if c == 4:
            return str(r.choice([9007199254740993, 10 ** 20, 123456789012345678901234567890]))
        if c == 5:
            return f'years_since("{r.randint(2000, 2030)}-{r.randint(1, 12):02d}' + \
                (f'-{r.randint(1, 28):02d}' if r.random() < 0.5 else "") + '")'
        return str(r.randrange(1, 10))

    def num(r, d):
        if d <= 0 or r.random() < 0.3:
            return lit(r)
        c = r.randrange(9)
        if c < 4:
            return f"{num(r, d - 1)} {r.choice(['+', '-', '*', '/', '//', '%'])} {num(r, d - 1)}"
        if c == 4:
            return f"-{num(r, d - 1)}"
        if c == 5:
            return f"({num(r, d - 1)})"
        if c == 6:
            return f"{r.choice(['abs', 'floor', 'ceil', 'round_half_up'])}({num(r, d - 1)})"
        if c == 7:
            return f"{r.choice(['min', 'max'])}({', '.join(num(r, d - 1) for _ in range(r.randint(1, 3)))})"
        return f"if({boolean(r, d - 1)}, {num(r, d - 1)}, {num(r, d - 1)})"

    def string(r, d):
        if d <= 0 or r.random() < 0.6:
            return r.choice(['"ih"', '"gas"', "s", "obj.y", '"a\\"b"'])
        return f"if({boolean(r, d - 1)}, {string(r, d - 1)}, {string(r, d - 1)})"

    def boolean(r, d):
        if d <= 0 or r.random() < 0.25:
            return r.choice(["true", "false", "t", "f"])
        c = r.randrange(7)
        if c < 2:
            return f"{num(r, d - 1)} {r.choice(['==', '!=', '<', '<=', '>', '>='])} {num(r, d - 1)}"
        if c == 2:
            return f"{string(r, d - 1)} {r.choice(['==', '!='])} {string(r, d - 1)}"
        if c == 3:
            return f"not {boolean(r, d - 1)}"
        if c == 4:
            return f"{boolean(r, d - 1)} {r.choice(['and', 'or'])} {boolean(r, d - 1)}"
        if c == 5:
            return f"({boolean(r, d - 1)})"
        return f"if({boolean(r, d - 1)}, {boolean(r, d - 1)}, {boolean(r, d - 1)})"

    def broken(r, d):
        x, y = num(r, d), num(r, d)
        return r.choice([
            f"{x} + {boolean(r, d)}", f"{x} == {string(r, d)}", f"zz + {x}", f"sqrt({x})", f"({x}",
            f"{x} < {y} < {x}", f"u + {x}", f"{x} / 0", f"{x} // (c * 2)", f"{x} {y}", f"{x} @ {y}",
            f'"{x}', f"not {x}", f"{boolean(r, d)} and {x} > 1", f"{boolean(r, d)} or {x} > 1", f"obj.z + {x}",
            f"if({x}, 1, 2)", f"if({boolean(r, d)}, {x})", f"abs({x}, {y})", f"min()", f"years_since({x})",
            f"{x} < {string(r, d)}", f"{string(r, d)} > {string(r, d)}", f"a.b + {x}", f"{x} % 0",
        ])

    out, seen = [], set()
    while len(out) < n:
        d = rng.randint(1, 3)
        c = rng.random()
        src = num(rng, d) if c < 0.45 else boolean(rng, d) if c < 0.7 else string(rng, d) if c < 0.75 else broken(rng, d)
        if src not in seen:
            seen.add(src)
            out.append(src)
    return out


def rand_ring(rng, arcs):
    n = rng.randint(3, 8)
    cx, cy = rng.randint(-5000, 5000), rng.randint(-5000, 5000)
    angles = sorted(rng.uniform(0, 360) for _ in range(n))
    pts = []
    for a in angles:
        rr = rng.randint(300, 5000)
        p = (cx + int(round(rr * math.cos(math.radians(a)))), cy + int(round(rr * math.sin(math.radians(a)))))
        if p not in pts:
            pts.append(p)
    if len(pts) < 3:
        return None
    if rng.random() < 0.5:
        pts.reverse()
    ring = []
    for i, p in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        chord = ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2) ** 0.5
        sag = 0
        if arcs and rng.random() < 0.4 and chord > 20:
            sag = rng.choice([-1, 1]) * rng.randint(1, max(1, int(chord / 4)))
        ring.append([p[0], p[1], sag])
    return ring


def ortho_ring(rng):
    w, h = rng.randint(1, 6000), rng.randint(1, 6000)
    x0, y0 = rng.randint(-3000, 3000), rng.randint(-3000, 3000)
    if rng.random() < 0.5:
        pts = [(x0, y0), (x0 + w, y0), (x0 + w, y0 + h), (x0, y0 + h)]
    else:
        cw, ch = rng.randint(1, max(1, w - 1)), rng.randint(1, max(1, h - 1))
        pts = [(x0, y0), (x0 + w, y0), (x0 + w, y0 + ch), (x0 + cw, y0 + ch), (x0 + cw, y0 + h), (x0, y0 + h)]
    if rng.random() < 0.5:
        pts.reverse()
    return pts


def gen_random(rec):
    E, G = rec.E, rec.G
    rec.origin = "random"
    rng = random.Random(SEED)

    env = {k: E.to_env(v) for k, v in EXPR_ENV.items()}
    for i, src in enumerate(gen_expressions(rng, 400)):
        rec.title = f"random expression {i + 1}"
        v = attempt(E.eval_expr, src, copy.deepcopy(env), [])
        if isinstance(v, Fraction):
            rec.title = f"random expression {i + 1} (to_json)"
            attempt(E.to_json, v, [])

    rings = 0
    while rings < 160:
        ring = rand_ring(rng, arcs=rings % 2 == 1) if rings % 4 else [[x, y, 0] for x, y in ortho_ring(rng)]
        if ring is None:
            continue
        rings += 1
        rec.title = f"random ring {rings}"
        add_geom_area(rec, ring)
    tri = 0
    while tri < 40:
        pts = [(rng.randint(-5, 5), rng.randint(-5, 5)) for _ in range(3)]
        s2 = (pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) - (pts[2][0] - pts[0][0]) * (pts[1][1] - pts[0][1])
        if s2 == 0:
            continue
        tri += 1
        rec.title = f"random small triangle {tri}"
        add_geom_area(rec, [[x, y, 0] for x, y in pts])

    thick = [0, 100, 120, 150, 180, 200]
    for i in range(80):
        pts = ortho_ring(rng) if i % 2 == 0 else [tuple(p[:2]) for p in (rand_ring(rng, False) or [])]
        if len(pts) < 3:
            continue
        steps = []
        for j, p in enumerate(pts):
            q = pts[(j + 1) % len(pts)]
            chord = ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2) ** 0.5
            sag = rng.choice([-1, 1]) * rng.randint(1, max(1, int(chord / 6))) if i % 4 == 2 and j == 0 and chord > 60 else 0
            steps.append((p, q, sag, rng.choice(thick)))
        ccw = G.ring_signed_area([(p, s) for p, _, s, _ in steps]) > 0
        rec.title = f"random offset ring {i + 1}"
        attempt(G.offset_ring_area, steps, ccw)

    for i in range(100):
        a = ortho_ring(rng)
        c = rng.randrange(5)
        xs, ys = [p[0] for p in a], [p[1] for p in a]
        if c == 0:
            dx = max(xs) - min(xs)
            b = [(x + dx, y) for x, y in a]
        elif c == 1:
            b = [(x + rng.choice([-1, 1]), y + rng.choice([-1, 0, 1])) for x, y in a]
        elif c == 2:
            x1, y1 = max(xs), min(ys)
            k = rng.randint(1, 3)
            b = [(x1 - k, y1 + 1000), (x1 + 1000, y1 + 1000), (x1 + 1000, y1 - 1000)]
        elif c == 3:
            b = [(p[0], p[1]) for p in ortho_ring(rng)]
        else:
            b = [(x + rng.randint(-2, 2), y + rng.randint(-2, 2)) for x, y in a][::-1]
        rec.title = f"random overlap {i + 1}"
        add_geom_overlap(rec, a, b)

    for i in range(60):
        p = (rng.randint(-3000, 3000), rng.randint(-3000, 3000))
        q = (p[0] + rng.randint(-4000, 4000), p[1] + rng.randint(-4000, 4000))
        chord = ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2) ** 0.5
        if chord < 4:
            continue
        sag = rng.choice([-1, 1]) * rng.randint(1, max(1, int(chord / 2)))
        rec.title = f"random arc {i + 1}"
        attempt(G.edge_points, p, q, sag)
    rec.title = None


def add_geom_area(rec, ring):
    G = rec.G
    parts = [((x, y), s) for x, y, s in ring]

    def run():
        signed = G.ring_signed_area(parts)
        return {"signed_area": enc(signed), "area_mm2": G.round_half_up(abs(signed))}

    try:
        expect = {"ok": run()}
    except Exception as e:
        rec.add("geom_area", {"ring": enc(ring)}, {"error": rec.error(e)})
        return
    check = rec.float_check_ring(ring)
    check["correctly_rounded"] = rec.correctly_rounded(run, expect["ok"])
    rec.add("geom_area", {"ring": enc(ring)}, expect, {"float_check": check})


def add_geom_overlap(rec, a, b):
    from shapely.geometry import Polygon
    pa, pb = Polygon(a), Polygon(b)
    try:
        area = pa.intersection(pb).area
        expect = {"ok": {"overlap": bool(area > 1), "a_contains_b": bool(pa.buffer(0.5).contains(pb)),
                         "a_valid": bool(pa.is_valid), "b_valid": bool(pb.is_valid)}}
    except Exception as e:
        expect = {"error": rec.error(e)}
    rec.add("geom_overlap", {"a": enc([list(p) for p in a]), "b": enc([list(p) for p in b])}, expect)


PATCH_SEG = re.compile(r"^([A-Za-z0-9_]+)\[([A-Za-z0-9_]+)=([^\]]*)\]$")


def resolve_path(doc, path):
    cur = doc
    parts = str(path).split(".")
    for seg in parts[:-1]:
        cur = step(cur, seg)
    return cur, parts[-1]


def step(cur, seg):
    m = PATCH_SEG.match(seg)
    if m:
        return next(x for x in cur[m[1]] if str(x.get(m[2])) == m[3])
    if isinstance(cur, list):
        return cur[int(seg)]
    return cur[seg]


def apply_patch(doc, ops):
    for op in ops or []:
        if "set" in op:
            parent, last = resolve_path(doc, op["set"])
            if isinstance(parent, list):
                parent[int(last)] = copy.deepcopy(op["value"])
            else:
                parent[last] = copy.deepcopy(op["value"])
        elif "delete" in op:
            parent, last = resolve_path(doc, op["delete"])
            del parent[int(last) if isinstance(parent, list) else last]
        elif "append" in op:
            parent, last = resolve_path(doc, op["append"])
            step(parent, last).append(copy.deepcopy(op["value"]))
        elif "duplicate" in op:
            parent, last = resolve_path(doc, op["duplicate"])
            item = copy.deepcopy(step(parent, last))
            item["id"] = op["id"]
            parent.append(item)
        elif "merge" in op:
            parent, last = resolve_path(doc, op["merge"])
            step(parent, last).update(copy.deepcopy(op["value"]))
        else:
            raise SystemExit(f"unknown patch operation {op}")
    return doc


def case_doc(spec_dir, c):
    if "doc" in c:
        doc = copy.deepcopy(c["doc"])
    else:
        doc = yaml.safe_load((spec_dir / "examples" / f"{c['base']}.yaml").read_text(encoding="utf-8"))
    return apply_patch(doc, c.get("patch"))


SHA_TOKEN = re.compile(r"@sha256:([^@]+)@")


def write_case_files(c, entry_default, work, spec_dir):
    d = Path(tempfile.mkdtemp(prefix="case", dir=work))
    root = d / "examples"
    shutil.copytree(spec_dir / "examples", root)
    files = dict(c.get("files") or {})
    entry = c.get("entry", entry_default)
    if "source" in c:
        src = c["source"]
        doc = yaml.safe_load((root / f"{src['base']}.yaml").read_text(encoding="utf-8"))
        files[entry] = yaml.safe_dump(apply_patch(doc, src.get("patch")), allow_unicode=True, sort_keys=False)
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text, encoding="utf-8")
    for rel, text in files.items():
        if SHA_TOKEN.search(text):
            text = SHA_TOKEN.sub(lambda m: hashlib.sha256((root / rel).parent.joinpath(m[1]).read_bytes()).hexdigest(), text)
            (root / rel).write_text(text, encoding="utf-8")
    return root / entry


def run_cases(rec, spec_dir, work):
    for cf in sorted(CASES_DIR.glob("*.yaml")):
        spec = yaml.safe_load(cf.read_text(encoding="utf-8"))
        names = set()
        for c in spec["cases"]:
            if c["name"] in names:
                raise SystemExit(f"{cf.name}: duplicate case name {c['name']}")
            names.add(c["name"])
            rec.origin, rec.name = f"case:{cf.name}", f"case-{cf.stem}-{c['name']}"
            rec.title, rec.claims = c["title"], c.get("claims")
            before = len(rec.records)
            run_case(rec, spec_dir, work, c)
            if len(rec.records) != before + 1:
                raise SystemExit(f"{cf.name}: case {c['name']} produced {len(rec.records) - before} records")
    rec.name = rec.claims = rec.title = None


def run_case(rec, spec_dir, work, c):
    E, V, B, G = rec.E, rec.V, rec.B, rec.G
    if "expr" in c:
        x = c["expr"]
        attempt(E.eval_expr, x["src"], {k: E.to_env(v) for k, v in (x.get("env") or {}).items()}, [])
    elif "render" in c:
        x = c["render"]
        attempt(E.render, x["template"], {k: E.to_env(v) for k, v in (x.get("env") or {}).items()}, [])
    elif "evaluate" in c:
        x = c["evaluate"]
        entry = write_case_files(x, "case.src.yaml", work, spec_dir)
        overrides = {k: yaml.safe_load(v) for k, v in (x.get("params") or {}).items()}
        ev = E.Evaluator(entry, overrides)
        attempt(ev.run)
    elif "changes" in c:
        entry = write_case_files(c["changes"], "case.changes.yaml", work, spec_dir)
        attempt(E.apply_changes, entry)
    elif "validate" in c:
        attempt(V.validate, case_doc(spec_dir, c["validate"]))
    elif "build" in c:
        x = c["build"]
        saved = B.P
        B.P = {**copy.deepcopy(saved), **copy.deepcopy(x.get("ruleset_params") or {})}
        try:
            attempt(B.build, case_doc(spec_dir, x), x.get("source", "case.yaml"))
        finally:
            B.P = saved
    elif "geom_area" in c:
        add_geom_area(rec, c["geom_area"]["ring"])
    elif "geom_overlap" in c:
        add_geom_overlap(rec, [tuple(p) for p in c["geom_overlap"]["a"]], [tuple(p) for p in c["geom_overlap"]["b"]])
    elif "geom_edge_points" in c:
        x = c["geom_edge_points"]
        attempt(G.edge_points, tuple(x["p"]), tuple(x["q"]), x["sagitta"])
    elif "geom_offset" in c:
        x = c["geom_offset"]
        attempt(G.offset_ring_area, [(tuple(p), tuple(q), s, t) for p, q, s, t in x["steps"]], x["interior_left"])
    else:
        raise SystemExit(f"case {c['name']} has no known kind")


def run_child(args, work, label):
    env = dict(os.environ, PYTHONHASHSEED="0", TMPDIR=str(work / f"tmp_{label}"))
    (work / f"tmp_{label}").mkdir()
    p = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--child", *args],
                       env=env, cwd=str(work), capture_output=True, text=True)
    return p


def spec_digest():
    h = hashlib.sha256()
    for p in sorted(SPEC.rglob("*")):
        if p.is_file() and "__pycache__" not in p.parts:
            h.update(str(p.relative_to(SPEC)).encode() + b"\0" + p.read_bytes() + b"\0")
    return h.hexdigest()


def main():
    before = spec_digest()
    work = Path(tempfile.mkdtemp(prefix="madori-export-"))
    try:
        records = []
        for label in SUITES + ("generate",):
            spec_copy = work / f"spec_{label}"
            shutil.copytree(SPEC, spec_copy, ignore=shutil.ignore_patterns("__pycache__"))
            out = work / f"{label}.jsonl"
            args = (["record", label] if label != "generate" else ["generate"]) + [str(spec_copy), str(out), str(work)]
            p = run_child(args, work, label)
            if p.returncode != 0 or not out.exists():
                sys.stdout.write(p.stdout[-4000:])
                sys.stderr.write(p.stderr[-8000:])
                print(f"FAIL: {label} exited with {p.returncode}", file=sys.stderr)
                return 1
            tail = [ln for ln in p.stdout.splitlines() if ln.strip()][-2:] if label != "generate" else []
            for ln in tail:
                print(f"  {label}: {ln}")
            with open(out, encoding="utf-8") as f:
                records += [json.loads(ln) for ln in f]
            if label == SUITES[-1] and check_minimums(count(records)):
                return 1
        files = name_records(records)
        write_fixtures(files, work)
        report(records)
        failed = False
        size = sum(p.stat().st_size for p in FIXTURES.rglob("*.json"))
        print(f"fixtures: {len(files)} files, {size} bytes")
        if size > SIZE_LIMIT:
            print(f"FAIL: fixtures exceed {SIZE_LIMIT} bytes", file=sys.stderr)
            failed = True
        if spec_digest() != before:
            print("FAIL: spec/ changed during the export", file=sys.stderr)
            failed = True
        return 1 if failed else 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


def name_records(records):
    counters, files = {}, {}
    for r in records:
        if "name" in r:
            name = r.pop("name")
        else:
            tag = r["origin"].split(":", 1)[-1]
            counters[(r["kind"], tag)] = counters.get((r["kind"], tag), 0) + 1
            name = f"{tag}-{counters[(r['kind'], tag)]:04d}"
        path = f"{r['kind']}/{name}.json"
        if path in files:
            raise SystemExit(f"duplicate fixture name {path}")
        files[path] = r
    return files


FIELD_ORDER = ("kind", "origin", "title", "site", "claims", "input", "expect", "float_check")


def write_fixtures(files, work):
    staged = work / "fixtures"
    for rel, r in files.items():
        ordered = {k: r[k] for k in FIELD_ORDER if k in r}
        extra = set(r) - set(FIELD_ORDER)
        if extra:
            raise SystemExit(f"{rel}: unexpected fields {sorted(extra)}")
        text = json.dumps(ordered, ensure_ascii=False, indent=1, allow_nan=False) + "\n"
        for bad in (str(work), str(ROOT), str(Path.home()) + "/", tempfile.gettempdir() + "/"):
            if bad in text:
                raise SystemExit(f"{rel}: contains a local path ({bad})")
        p = staged / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    if FIXTURES.exists():
        shutil.rmtree(FIXTURES)
    shutil.copytree(staged, FIXTURES)


def count(records):
    counts = {}
    for r in records:
        origin = r["origin"].split(":", 1)[0] if r["origin"].startswith("case:") else r["origin"]
        key = (origin.removeprefix("recorded:"), r["kind"])
        counts[key] = counts.get(key, 0) + 1
    return counts


def report(records):
    counts, by_kind = count(records), {}
    for r in records:
        by_kind[r["kind"]] = by_kind.get(r["kind"], 0) + 1
    print("records per entry point:")
    for kind in sorted(by_kind):
        parts = ", ".join(f"{o}={n}" for (o, k), n in sorted(counts.items()) if k == kind)
        print(f"  {kind:17} {by_kind[kind]:5}  ({parts})")
    print(f"  {'total':17} {len(records):5}")


def check_minimums(counts):
    failed = False
    recorded = {k: v for k, v in counts.items() if k[0] in SUITES}
    for key, low in sorted(MIN_RECORDED.items()):
        got = recorded.get(key, 0)
        if got < low:
            print(f"FAIL: {key[0]} recorded {got} {key[1]} calls, below the minimum {low} (S76)", file=sys.stderr)
            failed = True
    for key in sorted(set(recorded) - set(MIN_RECORDED)):
        print(f"FAIL: {key[0]} recorded {key[1]} calls but no minimum is fixed for it", file=sys.stderr)
        failed = True
    return failed


def child_main(argv):
    mode = argv[0]
    if mode == "record":
        suite, spec_dir, out, work = argv[1], Path(argv[2]), argv[3], Path(argv[4])
        return child_record(suite, spec_dir, out, Scrubber([work]))
    spec_dir, out, work = Path(argv[1]), argv[2], Path(argv[3])
    return child_generate(spec_dir, out, Scrubber([work]), Path(tempfile.mkdtemp(dir=os.environ["TMPDIR"])))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--child":
        sys.exit(child_main(sys.argv[2:]))
    sys.exit(main())
