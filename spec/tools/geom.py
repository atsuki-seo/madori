"""madori 1.0 の幾何: 円弧・面積・座標変換。validate.py と build.py が共通で使う。

面積の正の値は「mm² の整数(四捨五入)」。直線だけの多角形は座標が整数なので誤差なく求まる。
円弧を含む場合は倍精度で式どおり計算し、最後に mm² で丸める(SPEC 3.6・9.1)。
"""
from __future__ import annotations

import math

ARC_TOL_MM = 0.5   # 検証用に円弧を折れ線で近似するときの最大のずれ


def arc_geometry(p, q, sagitta):
    """円弧の (中心x, 中心y, 半径, 始点角, 回転方向(+1=反時計回り), 中心角)。sagitta>0 は p→q の左にふくらむ。"""
    (x1, y1), (x2, y2) = p, q
    chord = math.hypot(x2 - x1, y2 - y1)
    h = abs(sagitta)
    r = (chord * chord / 4 + h * h) / (2 * h)
    ux, uy = (x2 - x1) / chord, (y2 - y1) / chord
    nx, ny = -uy, ux                         # p→q の左向き
    sgn = 1 if sagitta > 0 else -1
    mx, my = (x1 + x2) / 2, (y1 + y2) / 2
    cx, cy = mx + nx * sgn * (h - r), my + ny * sgn * (h - r)
    theta = 2 * math.asin(min(1.0, chord / (2 * r)))
    if h > chord / 2:                        # 半円より大きい弧(規則 ARC-01 で禁止)
        theta = 2 * math.pi - theta
    a1 = math.atan2(y1 - cy, x1 - cx)
    # 左にふくらむ弧は p から見て時計回り(-1)に進む
    d = -1 if sagitta > 0 else 1
    return cx, cy, r, a1, d, theta


def edge_length(p, q, sagitta=None):
    if not sagitta:
        return math.hypot(q[0] - p[0], q[1] - p[1])
    _, _, r, _, _, th = arc_geometry(p, q, sagitta)
    return r * th


def point_along(p, q, sagitta, s):
    """from から辺に沿って長さ s の点と、そこでの進行方向の単位ベクトル。"""
    if not sagitta:
        L = math.hypot(q[0] - p[0], q[1] - p[1])
        ux, uy = (q[0] - p[0]) / L, (q[1] - p[1]) / L
        return (p[0] + ux * s, p[1] + uy * s), (ux, uy)
    cx, cy, r, a1, d, _ = arc_geometry(p, q, sagitta)
    a = a1 + d * s / r
    pt = (cx + r * math.cos(a), cy + r * math.sin(a))
    tx, ty = -math.sin(a) * d, math.cos(a) * d
    return pt, (tx, ty)


def edge_points(p, q, sagitta=None):
    """辺を折れ線にした点列(p から q まで。両端は正確に p, q)。"""
    if not sagitta:
        return [tuple(p), tuple(q)]
    cx, cy, r, a1, d, th = arc_geometry(p, q, sagitta)
    step = 2 * math.acos(max(-1.0, 1 - ARC_TOL_MM / r)) if r > ARC_TOL_MM else th
    n = max(4, math.ceil(th / step))
    pts = [tuple(p)]
    for i in range(1, n):
        a = a1 + d * th * i / n
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    pts.append(tuple(q))
    return pts


def segment_area(p, q, sagitta):
    """円弧と弦で囲まれた部分の面積(正)。"""
    _, _, r, _, _, th = arc_geometry(p, q, sagitta)
    return r * r / 2 * (th - math.sin(th))


def ring_signed_area(pts_and_arcs):
    """[(点, 次の点への辺の矢高(進行方向に対する左が正, 無ければ0))] → 符号付き面積(反時計回りが正)。"""
    n = len(pts_and_arcs)
    s2 = 0
    for i, (p, _) in enumerate(pts_and_arcs):
        q = pts_and_arcs[(i + 1) % n][0]
        s2 += p[0] * q[1] - q[0] * p[1]
    area = s2 / 2
    for i, (p, sag) in enumerate(pts_and_arcs):
        if sag:
            q = pts_and_arcs[(i + 1) % n][0]
            area -= math.copysign(segment_area(p, q, sag), sag)
    return area


def round_half_up(v: float) -> int:
    return int(math.floor(v + 0.5))


def transform(pt, mirror: bool, rot: int, origin=(0, 0)):
    """住戸座標 → 建物座標: 反転(x→-x) → 反時計回りに rot 度 → 平行移動。rot は 90 の倍数なので整数のまま。"""
    x, y = pt
    if mirror:
        x = -x
    for _ in range((rot // 90) % 4):
        x, y = -y, x
    return (x + origin[0], y + origin[1])


def transform_vec(v, mirror: bool, rot: int):
    x, y = v
    if mirror:
        x = -x
    a = math.radians(rot)
    return (x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a))


def bearing(v, north_deg: float) -> float:
    """図の +y から時計回りの角度 − 北の向き = 真方位(0=北, 90=東)。"""
    return (math.degrees(math.atan2(v[0], v[1])) - north_deg) % 360


DIR8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]


def dir8(b: float) -> str:
    return DIR8[int(((b + 22.5) % 360) // 45)]


def coplanar(points3d) -> bool:
    """整数座標の点がすべて1つの平面上にあるか(整数演算で厳密に判定)。"""
    pts = [tuple(int(v) for v in p) for p in points3d]
    p0 = pts[0]
    base = None
    for i in range(1, len(pts)):
        for j in range(i + 1, len(pts)):
            a = [pts[i][k] - p0[k] for k in range(3)]
            b = [pts[j][k] - p0[k] for k in range(3)]
            n = (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
            if n != (0, 0, 0):
                base = n
                break
        if base:
            break
    if base is None:
        return False
    return all(sum(base[k] * (p[k] - p0[k]) for k in range(3)) == 0 for p in pts)


# ------------------------------------------------------------------ 内法(壁厚の半分だけ内側へ寄せた境界)
def _inter_line_line(p1, d1, p2, d2):
    cross = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(cross) < 1e-12:
        return []
    k = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / cross
    return [(p1[0] + d1[0] * k, p1[1] + d1[1] * k)]


def _inter_line_circle(p, d, c, r):
    fx, fy = p[0] - c[0], p[1] - c[1]
    a = d[0] ** 2 + d[1] ** 2
    b = 2 * (fx * d[0] + fy * d[1])
    cc = fx * fx + fy * fy - r * r
    disc = b * b - 4 * a * cc
    if disc < -1e-9 * max(1.0, b * b):
        return []
    disc = math.sqrt(max(0.0, disc))
    return [(p[0] + d[0] * k, p[1] + d[1] * k) for k in ((-b - disc) / (2 * a), (-b + disc) / (2 * a))]


def _inter_circle_circle(c1, r1, c2, r2):
    dx, dy = c2[0] - c1[0], c2[1] - c1[1]
    dd = math.hypot(dx, dy)
    if dd < 1e-9 or dd > r1 + r2 + 1e-9 or dd < abs(r1 - r2) - 1e-9:
        return []
    a = (r1 * r1 - r2 * r2 + dd * dd) / (2 * dd)
    h = math.sqrt(max(0.0, r1 * r1 - a * a))
    mx, my = c1[0] + dx * a / dd, c1[1] + dy * a / dd
    return [(mx + dy * h / dd, my - dx * h / dd), (mx - dy * h / dd, my + dx * h / dd)]


def _same_curve(A, B):
    if A["type"] == B["type"] == "line":
        cross = A["d"][0] * B["d"][1] - A["d"][1] * B["d"][0]
        off = (B["p"][0] - A["p"][0]) * A["d"][1] - (B["p"][1] - A["p"][1]) * A["d"][0]
        return abs(cross) < 1e-12 and abs(off) < 1e-6 * math.hypot(*A["d"])
    if A["type"] == B["type"] == "arc":
        return math.dist(A["c"], B["c"]) < 1e-6 and abs(A["r"] - B["r"]) < 1e-6
    return False


def _project(curve, n):
    if curve["type"] == "line":
        p, d = curve["p"], curve["d"]
        k = ((n[0] - p[0]) * d[0] + (n[1] - p[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2)
        return (p[0] + d[0] * k, p[1] + d[1] * k)
    c, r = curve["c"], curve["r"]
    L = math.dist(n, c)
    return (c[0] + (n[0] - c[0]) * r / L, c[1] + (n[1] - c[1]) * r / L)


def offset_ring(steps, interior_left):
    """内側へ寄せた境界の (点列, 円弧の情報)。steps = [(P, Q, 進行方向の矢高 or 0, 壁厚)]。

    規則(SPEC 9.2):
      直線の辺は壁厚の半分だけ内側へ平行移動、円弧は同心円で半径を壁厚の半分だけ変える。
      隣り合う2本の交点のうち節点に最も近いものを角とする。ただし、交点が無いとき、同じ線(同じ円)のとき、
      交点が節点から両側の壁厚の和より遠いときは、節点からそれぞれへ下ろした垂線の足を順に結ぶ。
    """
    curves = []
    for P, Q, sag, t in steps:
        if not sag:
            dx, dy = Q[0] - P[0], Q[1] - P[1]
            L = math.hypot(dx, dy)
            nx, ny = (-dy / L, dx / L) if interior_left else (dy / L, -dx / L)
            curves.append({"type": "line", "p": (P[0] + nx * t / 2, P[1] + ny * t / 2), "d": (dx, dy), "t": t})
        else:
            cx, cy, r, a1, d, _ = arc_geometry(P, Q, sag)
            toward_interior = (sag > 0) == interior_left
            curves.append({"type": "arc", "c": (cx, cy), "r": r + t / 2 if toward_interior else r - t / 2,
                           "rot": d, "sag": sag, "t": t})
    n = len(steps)
    starts, ends = [None] * n, [None] * n
    for i in range(n):
        A, B = curves[i - 1], curves[i]
        node = steps[i][0]
        if _same_curve(A, B):
            pts = []
        elif A["type"] == "line" and B["type"] == "line":
            pts = _inter_line_line(A["p"], A["d"], B["p"], B["d"])
        elif A["type"] == "line":
            pts = _inter_line_circle(A["p"], A["d"], B["c"], B["r"])
        elif B["type"] == "line":
            pts = _inter_line_circle(B["p"], B["d"], A["c"], A["r"])
        else:
            pts = _inter_circle_circle(A["c"], A["r"], B["c"], B["r"])
        limit = A["t"] + B["t"]
        best = min(pts, key=lambda p: math.dist(p, node)) if pts else None
        if best is not None and math.dist(best, node) <= max(limit, 1e-6):
            ends[i - 1] = starts[i] = best
        else:
            ends[i - 1], starts[i] = _project(A, node), _project(B, node)
    return curves, starts, ends


def offset_ring_area(steps, interior_left):
    """内側へ寄せた境界で囲まれる面積(正, mm²)と、形を確かめるための折れ線。"""
    curves, S, E = offset_ring(steps, interior_left)
    poly = []
    for i in range(len(curves)):
        poly += [S[i], E[i]]
    area = 0.0
    m = len(poly)
    for i in range(m):
        (x1, y1), (x2, y2) = poly[i], poly[(i + 1) % m]
        area += (x1 * y2 - x2 * y1) / 2
    outline = []
    for i, c in enumerate(curves):
        outline.append(S[i])
        if c["type"] == "arc":
            a_s = math.atan2(S[i][1] - c["c"][1], S[i][0] - c["c"][0])
            a_e = math.atan2(E[i][1] - c["c"][1], E[i][0] - c["c"][0])
            th = ((a_e - a_s) * c["rot"]) % (2 * math.pi)
            seg = c["r"] ** 2 / 2 * (th - math.sin(th))
            area -= math.copysign(seg, c["sag"])
            k = max(4, int(th / 0.02))
            outline += [(c["c"][0] + c["r"] * math.cos(a_s + c["rot"] * th * j / k),
                         c["c"][1] + c["r"] * math.sin(a_s + c["rot"] * th * j / k)) for j in range(1, k)]
        outline.append(E[i])
    return abs(area), outline
