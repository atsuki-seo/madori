// H3D-01 to H3D-03, MEZ-01 to MEZ-04, STR-01 to STR-03, UNT-01 to UNT-03 (SPEC 4.4, 4.6).
//
// Contract: `heightIssues(model)` returns the issues of these codes only. Level order comes from
// `levelsByOrder` and `storeys`, floor numbers from `storeyNumber` (no floor 0). Checks that need a
// space's shape (stairs runs, spaces under a mezzanine) skip spaces without one. `spec.stairs` of a
// stairwell is looked up in `UnitTypeModel.ids`.
//
// `compareToLength` and `exceedsCeiling` decide positions along an edge and ceiling heights there for
// OPN-02, OPN-06, EQP-01, and EQP-07 too.

import type { Data, DataMap } from "../evaluate/data.ts";
import { pointAlong } from "../geom/arc.ts";
import { type IRegion, locatePoint, overlaps } from "../geom/exact.ts";
import { gridPoint } from "../geom/footprint.ts";
import { signSurd } from "../geom/surd.ts";
import { type Issue, issue } from "./issue.ts";
import {
  type BuildingModel,
  type DocModel,
  type LevelModel,
  levelsByOrder,
  type Plane,
  type PlaneSpace,
  storeyNumber,
  storeys,
  unitTypeOf,
  type UnitTypeModel,
} from "./model.ts";

type XY = readonly [bigint, bigint];

function field(d: DataMap | undefined, key: string): Data | undefined {
  return d !== undefined && Object.hasOwn(d, key) ? d[key] : undefined;
}

function ends(plane: Plane, edgeId: string): [XY, XY] | undefined {
  const e = plane.edges.get(edgeId);
  if (e?.ends === undefined) return undefined;
  const [[px, py], [qx, qy]] = e.ends;
  return [
    [BigInt(px), BigInt(py)],
    [BigInt(qx), BigInt(qy)],
  ];
}

// The sign of (twice / 2) - (length of the edge), undefined when a node is missing. Straight edges
// compare exactly. An arc's length r * theta is transcendental for integer chords and sagittas, so it never
// equals a half-integer, and the double comparison decides it.
export function compareToLength(plane: Plane, edgeId: string, twice: bigint): -1 | 0 | 1 | undefined {
  const e = plane.edges.get(edgeId)!;
  const xy = ends(plane, edgeId);
  if (xy === undefined) return undefined;
  if (e.sagitta !== 0) {
    const d = Number(twice) / 2 - plane.length(edgeId)!;
    return d < 0 ? -1 : d > 0 ? 1 : 0;
  }
  const [[px, py], [qx, qy]] = xy;
  return signSurd(-2n, (qx - px) ** 2n + (qy - py) ** 2n, twice);
}

export function defaultCeiling(lv: LevelModel | undefined): bigint | undefined {
  return lv === undefined ? undefined : (field(lv.data, "default_ceiling_height_mm") as bigint | undefined);
}

interface CeilingPlane {
  readonly p0: readonly [bigint, bigint, bigint];
  readonly n: readonly [bigint, bigint, bigint];
}

// The plane through the given heights, from the first two vectors out of the first point whose normal
// is not horizontal, as the reference implementation picks it (spec/tools/validate.py ceiling_at). When
// H3D-01 and H3D-02 hold, every choice gives the same plane.
function ceilingPlane(plane: Plane, heights: DataMap): CeilingPlane | undefined {
  const pts: (readonly [bigint, bigint, bigint])[] = [];
  for (const [n, z] of Object.entries(heights)) {
    const p = plane.nodes.get(n);
    if (p !== undefined) pts.push([BigInt(p[0]), BigInt(p[1]), z as bigint]);
  }
  const p0 = pts[0];
  if (p0 === undefined) return undefined;
  for (let i = 1; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const [ax, ay, az] = [0, 1, 2].map((k) => pts[i]![k]! - p0[k]!) as [bigint, bigint, bigint];
      const [bx, by, bz] = [0, 1, 2].map((k) => pts[j]![k]! - p0[k]!) as [bigint, bigint, bigint];
      const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx] as const;
      if (n[2] !== 0n) return { p0, n };
    }
  }
  return undefined;
}

// Whether `top` (mm above the level floor) is above the ceiling of `spaceId` at the point twice / 2
// along the edge, clamped to the edge; undefined when the ceiling there is unknown. Without a ceiling
// of its own, an outdoor space or a void has no ceiling and any other space takes the level default
// (SPEC 4.4, 4.12; the reference implementation decides the outdoor and void case).
export function exceedsCeiling(
  plane: Plane,
  levelDefault: bigint | undefined,
  spaceId: string,
  edgeId: string,
  twice: bigint,
  top: bigint,
): boolean | undefined {
  const space = plane.spaces.get(spaceId)!;
  const c = field(space.data, "ceiling") as DataMap | undefined;
  const flat = field(c, "height_mm") as bigint | undefined;
  if (flat !== undefined) return top > flat;
  const heights = field(c, "heights") as DataMap | undefined;
  if (heights === undefined) {
    if (space.group === "outdoor" || space.kind === "void") return undefined;
    return levelDefault === undefined ? undefined : top > levelDefault;
  }
  const cp = ceilingPlane(plane, heights);
  const xy = ends(plane, edgeId);
  if (cp === undefined || xy === undefined) return undefined;
  const {
    p0: [x0, y0, z0],
    n: [nx, ny, nz],
  } = cp;
  const [[px, py], [qx, qy]] = xy;
  const e = plane.edges.get(edgeId)!;
  const beyond = compareToLength(plane, edgeId, twice)! >= 0;
  if (e.sagitta !== 0) {
    const len = plane.length(edgeId)!;
    const [[x, y]] = pointAlong(e.ends![0], e.ends![1], e.sagitta, beyond ? len : Number(twice) / 2);
    const z = Number(z0) - (Number(nx) * (x - Number(x0)) + Number(ny) * (y - Number(y0))) / Number(nz);
    return Number(top) > z;
  }
  // z(s) = (a - b * s/L) / nz along the edge, with L its length; top > z(s) is decided by the sign of
  // (k + b * s/L) * nz for k = top * nz - a, and 2L * (k + b * s/L) = 2k * sqrt(D) + b * twice.
  const a = z0 * nz - (nx * (px - x0) + ny * (py - y0));
  const b = nx * (qx - px) + ny * (qy - py);
  const k = top * nz - a;
  const sign = beyond ? (k + b > 0n ? 1 : k + b < 0n ? -1 : 0) : signSurd(2n * k, (qx - px) ** 2n + (qy - py) ** 2n, b * twice);
  return sign * (nz > 0n ? 1 : -1) > 0;
}

// Exact integer test of SPEC 4.4: all points lie on one plane. Points that are all on one line span no
// plane and fail, as in the reference implementation.
function coplanar(pts: readonly (readonly [bigint, bigint, bigint])[]): boolean {
  const p0 = pts[0]!;
  for (let i = 1; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const a = [0, 1, 2].map((k) => pts[i]![k]! - p0[k]!);
      const b = [0, 1, 2].map((k) => pts[j]![k]! - p0[k]!);
      const n = [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
      if (n.some((v) => v !== 0n)) {
        return pts.every((p) => n.reduce((s, v, k) => s + v * (p[k]! - p0[k]!), 0n) === 0n);
      }
    }
  }
  return false;
}

function ceilingIssues(plane: Plane, levelDefault: bigint | undefined, out: Issue[]): void {
  for (const s of plane.spaces.values()) {
    const at = `${plane.where} space ${s.id}`;
    const c = field(s.data, "ceiling") as DataMap | undefined;
    const heights = field(c, "heights") as DataMap | undefined;
    if (heights !== undefined) {
      const ringNodes = s.rings.flat();
      const ring = new Set(ringNodes);
      const missing = ringNodes.filter((n) => !Object.hasOwn(heights, n));
      const extra = Object.keys(heights).filter((n) => !ring.has(n));
      if (missing.length > 0 || extra.length > 0) {
        out.push(
          issue("H3D-01", `${at}: a sloped ceiling needs the heights of exactly its ring nodes (missing ${missing.join(", ") || "none"}, extra ${extra.join(", ") || "none"})`),
        );
      } else if (ringNodes.every((n) => plane.nodes.has(n))) {
        const pts = ringNodes.map((n) => {
          const [x, y] = plane.nodes.get(n)!;
          return [BigInt(x), BigInt(y), heights[n] as bigint] as const;
        });
        if (!coplanar(pts)) out.push(issue("H3D-02", `${at}: the ceiling heights do not lie on one plane`));
      }
    }
    if (s.kind === "void") continue;
    const flat = field(c, "height_mm") as bigint | undefined;
    const lows =
      heights !== undefined
        ? (Object.values(heights) as bigint[])
        : flat !== undefined
          ? [flat]
          : levelDefault !== undefined
            ? [levelDefault]
            : [];
    const floor = (field(s.data, "floor_offset_mm") as bigint | undefined) ?? 0n;
    if (lows.some((z) => z <= floor)) out.push(issue("H3D-03", `${at}: the ceiling is not above the floor`));
  }
}

const MEZZANINE_KINDS = new Set(["loft", "attic_storage", "void", "stairwell"]);

// The highest ceiling of a space under a mezzanine, from the floor of its storey.
function topOf(s: PlaneSpace, storey: LevelModel): bigint | undefined {
  const c = field(s.data, "ceiling") as DataMap | undefined;
  const heights = field(c, "heights") as DataMap | undefined;
  if (heights !== undefined) return (Object.values(heights) as bigint[]).reduce((m, z) => (z > m ? z : m));
  return (field(c, "height_mm") as bigint | undefined) ?? defaultCeiling(storey);
}

function levelIssues(t: UnitTypeModel, out: Issue[]): void {
  const ordered = levelsByOrder(t);
  if (!ordered.every((lv, i) => lv.order === BigInt(i))) {
    out.push(issue("UNT-01", `unit type ${t.id}: level orders must run 0, 1, 2, ...`));
  }
  if (ordered.length > 0 && ordered[0]!.kind !== "storey") {
    out.push(issue("MEZ-02", `unit type ${t.id}: the lowest level must be a storey`));
  }
  ordered.forEach((lv, k) => {
    if (lv.kind !== "mezzanine") return;
    const at = lv.plane.where;
    const elevation = field(lv.data, "elevation_mm") as bigint | undefined;
    if (elevation === undefined) out.push(issue("MEZ-02", `${at}: a mezzanine needs elevation_mm`));
    const bad = [...lv.plane.spaces.values()].filter((s) => !MEZZANINE_KINDS.has(s.kind)).map((s) => s.id);
    if (bad.length > 0) {
      out.push(issue("MEZ-01", `${at}: only lofts, attic storage, voids, and stairwells go on a mezzanine (${bad.join(", ")})`));
    }
    const storey = ordered.slice(0, k).filter((x) => x.kind === "storey").at(-1);
    if (storey === undefined || elevation === undefined) return;
    for (const ms of lv.plane.spaces.values()) {
      const region = lv.plane.shape(ms.id)?.region;
      if (region === undefined) continue;
      const under = [...storey.plane.spaces.values()].filter((s) => {
        const r = storey.plane.shape(s.id)?.region;
        return r !== undefined && overlaps(r, region);
      });
      if (ms.kind === "void") {
        const tops = under.map((s) => topOf(s, storey));
        if (tops.every((tp) => tp !== undefined && tp <= elevation)) {
          out.push(issue("MEZ-04", `${at}: no space under void ${ms.id} has a ceiling above the mezzanine floor`));
        }
        continue;
      }
      for (const s of under) {
        const top = topOf(s, storey);
        if (top !== undefined && top > elevation) {
          out.push(issue("MEZ-03", `${at}: the ceiling of ${s.id} (${top} mm) under ${ms.id} is above the mezzanine floor (${elevation} mm)`));
        }
      }
    }
  });
}

function inside(region: IRegion, p: Data): boolean {
  return locatePoint(gridPoint(p as unknown as XY), region) !== "outside";
}

function stairsIssues(t: UnitTypeModel, out: Issue[]): void {
  const levelIds = new Set(t.levels.map((lv) => lv.id));
  for (const lv of t.levels) {
    for (const s of lv.plane.spaces.values()) {
      const at = `${lv.plane.where} space ${s.id}`;
      const spec = field(s.data, "spec") as DataMap | undefined;
      if (s.kind === "stairs" && spec !== undefined) {
        const to = spec.to_level as string;
        if (!levelIds.has(to) || to === lv.id) {
          out.push(issue("STR-01", `${at}: to_level must be another level of unit type ${t.id}`));
        }
        const region = lv.plane.shape(s.id)?.region;
        const run = spec.run as DataMap;
        for (const end of ["from", "to"] as const) {
          if (region !== undefined && !inside(region, run[end]!)) {
            out.push(issue("STR-02", `${at}: run.${end} is outside the stairs`));
          }
        }
      }
      if (s.kind === "stairwell" && spec !== undefined) {
        const st = t.ids.byId.get(spec.stairs as string);
        if (st === undefined || st.kind !== "space" || st.data.kind !== "stairs") {
          out.push(issue("STR-03", `${at}: spec.stairs must name a stairs space`));
        } else if ((st.data.spec as DataMap).to_level !== lv.id) {
          out.push(issue("STR-03", `${at}: stairs ${st.id} does not go up to ${lv.id}`));
        }
      }
    }
  }
}

export function heightIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  for (const b of m.buildings) {
    for (const f of b.floors ?? []) ceilingIssues(f.plane, undefined, out);
    for (const t of b.unitTypes) {
      for (const lv of t.levels) ceilingIssues(lv.plane, defaultCeiling(lv), out);
      levelIssues(t, out);
      stairsIssues(t, out);
    }
    unitIssues(b, out);
  }
  return out;
}

function unitIssues(b: BuildingModel, out: Issue[]): void {
  const byNumber = new Map<string, string[]>();
  for (const u of b.units) {
    const n = field(u, "room_number") as string | undefined;
    if (n !== undefined) byNumber.set(n, [...(byNumber.get(n) ?? []), u.id as string]);
  }
  for (const [n, ids] of byNumber) {
    if (ids.length > 1) out.push(issue("UNT-02", `building ${b.id}: room number ${n} is used by ${ids.join(", ")}`));
  }
  const lo = -((field(b.data, "floors_below") as bigint | undefined) ?? 0n);
  const hi = b.data.floors_above as bigint;
  for (const u of b.units) {
    const t = unitTypeOf(b, u);
    const floor = field(u, "floor") as bigint | undefined;
    if (field(u, "placement") !== undefined || t === undefined || floor === undefined) continue;
    const count = storeys(t).length;
    const top = storeyNumber(floor, count - 1);
    if (!(lo <= floor && top <= hi)) {
      out.push(issue("UNT-03", `unit ${u.id as string}: ${count} storeys from floor ${floor} leave floors ${lo} to ${hi}`));
    }
  }
}
