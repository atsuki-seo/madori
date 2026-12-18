import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import geomArea from "../scripts/adapters/geom_area.ts";
import geomEdgePoints from "../scripts/adapters/geom_edge_points.ts";
import geomOffset from "../scripts/adapters/geom_offset.ts";
import geomOverlap from "../scripts/adapters/geom_overlap.ts";
import { type Adapter, compareResult, parseDivergences, parseFixture } from "../scripts/lib/fixtures.ts";
import {
  arcGeometry,
  EXACT_ARC_TOL_MM,
  edgePoints,
  GRID,
  gridEdgePoints,
  gridRing,
  type Point,
  type RingVertex,
} from "../src/core/geom/arc.ts";
import { ringSignedArea, spaceAreaMm2 } from "../src/core/geom/area.ts";
import { type Box, boxesMeet, boxIndex, boxOf } from "../src/core/geom/box.ts";
import {
  type IRing,
  isSimpleRing,
  locatePoint,
  overlaps,
  regionWithin,
  segmentWithin,
  twiceIntersectionArea,
} from "../src/core/geom/exact.ts";
import { acos, asin, atan2, cos, hypot, sin } from "../src/core/geom/float.ts";
import { netInteriorArea, offsetRingArea } from "../src/core/geom/offset.ts";
import {
  bearingDeg,
  dir8,
  outwardNormal,
  type Rotation,
  transformFrontDeg,
  transformPoint,
  transformSagitta,
  transformVector,
} from "../src/core/geom/transform.ts";

const ROOT = join(import.meta.dirname, "..");
const ADAPTERS: Record<string, Adapter> = {
  geom_area: geomArea,
  geom_edge_points: geomEdgePoints,
  geom_offset: geomOffset,
  geom_overlap: geomOverlap,
};
const DIVERGENCES = parseDivergences(readFileSync(join(ROOT, "conformance/divergences.yaml"), "utf8"));
const listed = new Set(DIVERGENCES.map((d) => d.case));

const ring = (pts: [number, number][]): IRing => pts.map(([x, y]) => [BigInt(x), BigInt(y)] as const);
const square = (x: number, y: number, s: number) =>
  ring([
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
  ]);

describe("fixtures", () => {
  for (const [kind, adapter] of Object.entries(ADAPTERS)) {
    const dir = join(ROOT, "conformance/fixtures", kind);
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    it(`${kind}: every fixture matches the reference or is listed in divergences.yaml (${files.length})`, () => {
      const wrong: string[] = [];
      for (const file of files) {
        const id = `${kind}/${file}`;
        const fixture = parseFixture(id, readFileSync(join(dir, file), "utf8"));
        const verdict = compareResult(fixture, adapter(fixture.input));
        if (verdict.match === listed.has(id)) wrong.push(`${id}: ${verdict.match ? "listed but matches" : verdict.reason}`);
      }
      expect(wrong).toEqual([]);
    });
  }

  it("every geom divergence names a test in this file", () => {
    const source = readFileSync(join(ROOT, "test/geom.test.ts"), "utf8");
    const names = new Set([...source.matchAll(/\bit\("([^"]+)"/g)].map((m) => `test/geom.test.ts > ${m[1]}`));
    const entries = parseYaml(readFileSync(join(ROOT, "conformance/divergences.yaml"), "utf8")) as {
      case: string;
      test: string;
    }[];
    const geom = entries.filter((d) => d.case.startsWith("geom_"));
    expect(geom.length).toBeGreaterThan(0);
    expect(geom.filter((d) => !names.has(d.test)).map((d) => `${d.case}: ${d.test}`)).toEqual([]);
  });
});

describe("exact overlap and containment (S54)", () => {
  it("two rectangles sharing an edge do not overlap", () => {
    expect(overlaps([square(0, 0, 1000)], [square(1000, 0, 1000)])).toBe(false);
  });

  it("rectangles touching at a corner do not overlap", () => {
    expect(overlaps([square(0, 0, 1000)], [square(1000, 1000, 1000)])).toBe(false);
  });

  it("shifted by 1 mm they overlap by a 1000 mm2 strip", () => {
    const b = ring([
      [999, 0],
      [2000, 0],
      [2000, 1000],
      [999, 1000],
    ]);
    expect(overlaps([square(0, 0, 1000)], [b])).toBe(true);
    expect(twiceIntersectionArea([square(0, 0, 1000)], [b])).toEqual([2000n, 1n]);
  });

  it("a triangular overlap of 0.5 mm2 is an overlap", () => {
    const b = ring([
      [999, 1000],
      [1000, 999],
      [2000, 2000],
    ]);
    expect(twiceIntersectionArea([square(0, 0, 1000)], [b])).toEqual([1n, 1n]);
    expect(overlaps([square(0, 0, 1000)], [b])).toBe(true);
  });

  it("an overlap of 1000/1001 mm2 is an overlap", () => {
    // The reference's shapely area is 0.999..., below its 1 mm2 threshold (fixture geom_overlap/random-0006).
    const fixture = JSON.parse(readFileSync(join(ROOT, "conformance/fixtures/geom_overlap/random-0006.json"), "utf8"));
    const a = ring(fixture.input.a);
    const b = ring(fixture.input.b);
    expect(twiceIntersectionArea([a], [b])).toEqual([2000n, 1001n]);
    expect(overlaps([a], [b])).toBe(true);
  });

  it("identical and nested regions overlap", () => {
    expect(overlaps([square(0, 0, 10)], [square(0, 0, 10)])).toBe(true);
    expect(overlaps([square(0, 0, 10)], [square(2, 2, 3)])).toBe(true);
  });

  it("a space inside another space's hole does not overlap it", () => {
    const room = [square(0, 0, 1000), square(400, 400, 200)];
    expect(overlaps(room, [square(400, 400, 200)])).toBe(false);
    expect(overlaps(room, [square(450, 450, 200)])).toBe(true);
  });

  it("containment allows touching the boundary from inside, not crossing it", () => {
    const outer = [square(0, 0, 1000)];
    expect(regionWithin([square(0, 0, 500)], outer)).toBe(true);
    expect(regionWithin([square(501, 0, 500)], outer)).toBe(false);
    expect(regionWithin([square(500, 500, 500)], outer)).toBe(true);
    expect(regionWithin([square(0, 0, 1000)], [square(0, 0, 1000), square(400, 400, 100)])).toBe(false);
  });

  it("locates points and segments exactly", () => {
    const room = [square(0, 0, 1000), square(400, 400, 200)];
    expect(locatePoint([500n, 100n], room)).toBe("inside");
    expect(locatePoint([1000n, 100n], room)).toBe("boundary");
    expect(locatePoint([500n, 500n], room)).toBe("outside");
    expect(locatePoint([1001n, 100n], room)).toBe("outside");
    expect(segmentWithin([0n, 0n], [1000n, 0n], room)).toBe(true);
    expect(segmentWithin([0n, 500n], [1000n, 500n], room)).toBe(false);
  });

  it("recognizes simple rings", () => {
    expect(isSimpleRing(square(0, 0, 10))).toBe(true);
    const bowTie = ring([
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
    ]);
    expect(isSimpleRing(bowTie)).toBe(false);
    const doubledBack = ring([
      [0, 0],
      [10, 0],
      [5, 0],
      [5, 5],
    ]);
    expect(isSimpleRing(doubledBack)).toBe(false);
    const selfTouching = ring([
      [0, 0],
      [10, 0],
      [10, 10],
      [5, 0],
      [0, 10],
    ]);
    expect(isSimpleRing(selfTouching)).toBe(false);
    expect(isSimpleRing(ring([[0, 0], [10, 0], [20, 0]]))).toBe(false);
  });
});

describe("box index", () => {
  it("finds exactly the boxes that hold a point, including on their sides", () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return BigInt(seed % n);
    };
    const boxes: Box[] = Array.from({ length: 300 }, () => {
      const [x, y] = [rand(1000), rand(1000)];
      return { minX: x, minY: y, maxX: x + rand(80), maxY: y + rand(80) };
    });
    const query = boxIndex(boxes, (b) => b);
    for (let k = 0; k < 500; k++) {
      const [x, y, w] = [rand(2200), rand(2200), 1n + rand(2)];
      const expected = boxes.filter((b) => b.minX * w <= x && x <= b.maxX * w && b.minY * w <= y && y <= b.maxY * w);
      expect(new Set(query(x, y, w))).toEqual(new Set(expected));
    }
  });

  it("tells interiors that meet from boxes that only touch", () => {
    const a: Box = { minX: 0n, minY: 0n, maxX: 10n, maxY: 10n };
    const touching: Box = { minX: 10n, minY: 0n, maxX: 20n, maxY: 10n };
    expect(boxesMeet(a, touching, true)).toBe(false);
    expect(boxesMeet(a, touching, false)).toBe(true);
    expect(boxesMeet(a, { ...touching, minX: 9n }, true)).toBe(true);
    expect(boxOf([])).toBeUndefined();
  });
});

// The largest distance between the polyline and the arc: at each vertex (off the circle by rounding)
// and at each chord's midpoint (the chord's own sagitta).
function maxDeviation(p: Point, q: Point, sagitta: number, pts: Point[]): number {
  const g = arcGeometry(p, q, sagitta);
  const off = (x: number, y: number) => Math.abs(Math.hypot(x - g.cx, y - g.cy) - g.r);
  let worst = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i]!;
    worst = Math.max(worst, off(x, y));
    if (i + 1 < pts.length) {
      const [x2, y2] = pts[i + 1]!;
      worst = Math.max(worst, off((x + x2) / 2, (y + y2) / 2));
    }
  }
  return worst;
}

describe("arc approximation (S55)", () => {
  const p: Point = [0, 0];
  const q: Point = [2000, 0];
  const sagittas = [1, 2, 5, 10, 50, 100, 300, 600, 999, 1000, -1, -100, -1000];

  it("every approximation point stays within 0.5 mm of the arc for stepped sagittas", () => {
    for (const s of sagittas) {
      expect(maxDeviation(p, q, s, edgePoints(p, q, s)), `sagitta ${s}`).toBeLessThanOrEqual(0.5 + 1e-9);
      const grid = gridEdgePoints(p, q, s).map(([x, y]): Point => [Number(x) / GRID, Number(y) / GRID]);
      expect(maxDeviation(p, q, s, grid), `grid, sagitta ${s}`).toBeLessThanOrEqual(0.5);
    }
  });

  it("uses the tolerance: the deviation of a large arc is close to it, not far below", () => {
    expect(maxDeviation(p, q, 1000, edgePoints(p, q, 1000))).toBeGreaterThan(0.3);
    expect(maxDeviation(p, q, 1000, edgePoints(p, q, 1000, EXACT_ARC_TOL_MM))).toBeLessThan(0.5);
  });

  it("keeps the end points exact", () => {
    const pts = gridEdgePoints([0, 0], [2000, 0], 300);
    expect(pts[0]).toEqual([0n, 0n]);
    expect(pts.at(-1)).toEqual([2000n * BigInt(GRID), 0n]);
  });

  it("gives the same grid points for an arc edge walked in either direction", () => {
    const forward = gridEdgePoints([0, 0], [2000, 700], 300);
    const backward = gridEdgePoints([2000, 700], [0, 0], -300);
    expect(backward).toEqual([...forward].reverse());
  });

  it("two spaces sharing an arc edge touch but do not overlap", () => {
    const left: RingVertex[] = [
      [0, 0, -400],
      [2000, 0, 0],
      [2000, -1500, 0],
      [0, -1500, 0],
    ];
    const right: RingVertex[] = [
      [2000, 0, 400],
      [0, 0, 0],
      [0, 1500, 0],
      [2000, 1500, 0],
    ];
    expect(overlaps([gridRing(left)], [gridRing(right)])).toBe(false);
  });
});

describe("area (S56, S57)", () => {
  it("rounds an odd doubled area half up", () => {
    expect(spaceAreaMm2([[0, 0, 0], [1, 0, 0], [0, 1, 0]])).toBe(1);
    expect(spaceAreaMm2([[0, 0, 0], [3, 0, 0], [0, 1, 0]])).toBe(2);
    expect(spaceAreaMm2([[0, 0, 0], [0, 1, 0], [3, 0, 0]])).toBe(2);
    expect(spaceAreaMm2([[0, 0, 0], [5, 0, 0], [0, 1, 0]])).toBe(3);
  });

  it("is exact for straight edges beyond double precision", () => {
    const big = 2 ** 40;
    expect(spaceAreaMm2([[big, big, 0], [big + 3, big, 0], [big, big + 1, 0]])).toBe(2);
  });

  it("subtracts holes before rounding", () => {
    const outer: RingVertex[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
    const hole: RingVertex[] = [[1, 1, 0], [1, 2, 0], [2, 1, 0]];
    expect(spaceAreaMm2(outer, [hole])).toBe(100); // 100 - 0.5 = 99.5 rounds up
  });

  it("adds the segment of an arc that bulges outward and subtracts one that bulges inward", () => {
    const seg = Math.PI * 1000 ** 2 / 2;
    const rect: RingVertex[] = [[0, 0, 0], [2000, 0, 0], [2000, 1000, 0], [0, 1000, 0]];
    const outward: RingVertex[] = [[0, 0, -1000], [2000, 0, 0], [2000, 1000, 0], [0, 1000, 0]];
    const inward: RingVertex[] = [[0, 0, 900], [2000, 0, 0], [2000, 1000, 0], [0, 1000, 0]];
    expect(ringSignedArea(rect)).toBe(2_000_000);
    expect(ringSignedArea(outward)).toBeCloseTo(2_000_000 + seg, 6);
    const g = arcGeometry([0, 0], [2000, 0], 900);
    expect(ringSignedArea(inward)).toBeCloseTo(2_000_000 - (g.r ** 2 / 2) * (g.theta - Math.sin(g.theta)), 6);
    expect(spaceAreaMm2(outward)).toBe(3_570_796);
    const clockwise: RingVertex[] = [[0, 0, 0], [0, 1000, 0], [2000, 1000, 0], [2000, 0, 1000]];
    expect(ringSignedArea(clockwise)).toBeCloseTo(-(2_000_000 + seg), 6);
  });
});

describe("net interior area (S59)", () => {
  const box = (t: number | undefined) =>
    [
      [[0, 0, 0], t],
      [[4000, 0, 0], t],
      [[4000, 4000, 0], t],
      [[0, 4000, 0], t],
    ] as const;

  it("moves each edge inward by half its thickness", () => {
    expect(netInteriorArea([box(200)])).toMatchObject({ ok: true, mm2: 3800 * 3800 });
    expect(netInteriorArea([box(0)])).toMatchObject({ ok: true, mm2: 4000 * 4000 });
  });

  it("joins a thickness change partway with the feet of the perpendiculars", () => {
    const { area } = offsetRingArea(
      [
        [[0, 0], [2000, 0], 0, 200],
        [[2000, 0], [4000, 0], 0, 100],
        [[4000, 0], [4000, 4000], 0, 200],
        [[4000, 4000], [0, 4000], 0, 200],
        [[0, 4000], [0, 0], 0, 200],
      ],
      true,
    );
    expect(area).toBe(1900 * 3800 + 1900 * 3850);
  });

  it("moves a hole toward the space", () => {
    const hole = [
      [[1000, 1000, 0], 100],
      [[1000, 2000, 0], 100],
      [[2000, 2000, 0], 100],
      [[2000, 1000, 0], 100],
    ] as const;
    expect(netInteriorArea([box(0), hole])).toMatchObject({ ok: true, mm2: 16_000_000 - 1100 * 1100 });
  });

  it("is not computed when a wall thickness is unknown", () => {
    const r = [...box(200)];
    r[2] = [[4000, 4000, 0], undefined];
    expect(netInteriorArea([r])).toEqual({ ok: false, ring: 0, edge: 2 });
  });
});

describe("transforms (S32)", () => {
  // Expected values by hand: mirror x -> -x first, then quarter turns counter-clockwise.
  const cases: [boolean, Rotation, Point, number][] = [
    [false, 0, [1, 2], 30],
    [false, 90, [-2, 1], 120],
    [false, 180, [-1, -2], 210],
    [false, 270, [2, -1], 300],
    [true, 0, [-1, 2], 150],
    [true, 90, [-2, -1], 240],
    [true, 180, [1, -2], 330],
    [true, 270, [2, 1], 60],
  ];

  it("mirrors, then rotates, then translates, for all four rotations", () => {
    for (const [mirror, rot, point, front] of cases) {
      expect(transformPoint([1, 2], mirror, rot), `${mirror} ${rot}`).toEqual(point);
      expect(transformPoint([1, 2], mirror, rot, [5000, -10]), `${mirror} ${rot}`).toEqual([
        point[0] + 5000,
        point[1] - 10,
      ]);
      expect(transformVector([1, 2], mirror, rot)).toEqual(point);
      expect(transformFrontDeg(30, mirror, rot), `${mirror} ${rot}`).toBe(front);
      expect(transformSagitta(100, mirror)).toBe(mirror ? -100 : 100);
    }
  });

  it("turns the facing direction the same way as the geometry", () => {
    for (const [mirror, rot] of cases) {
      for (const front of [0, 30, 90, 135, 270]) {
        const rad = (front * Math.PI) / 180;
        const [vx, vy] = transformVector([Math.cos(rad), Math.sin(rad)], mirror, rot);
        const turned = (transformFrontDeg(front, mirror, rot) * Math.PI) / 180;
        expect(vx).toBeCloseTo(Math.cos(turned), 12);
        expect(vy).toBeCloseTo(Math.sin(turned), 12);
      }
    }
  });
});

describe("directions (SPEC 9.5)", () => {
  it("measures bearings clockwise from +y and subtracts north", () => {
    expect(bearingDeg([0, 1], 0)).toBe(0);
    expect(bearingDeg([1, 0], 0)).toBe(90);
    expect(bearingDeg([0, -1], 0)).toBe(180);
    expect(bearingDeg([-1, 0], 0)).toBe(270);
    expect(bearingDeg([0, 1], 30)).toBe(330);
    expect(bearingDeg([1, 0], -30)).toBe(120);
  });

  it("puts a sector boundary on its clockwise side", () => {
    expect(dir8(0)).toBe("N");
    expect(dir8(22.499999)).toBe("N");
    expect(dir8(22.5)).toBe("NE");
    expect(dir8(337.5)).toBe("N");
    expect(dir8(337.49)).toBe("NW");
    expect(dir8(180)).toBe("S");
  });

  it("points the outward normal away from the space", () => {
    expect(outwardNormal([0, 0], [1000, 0], 0, 500, true)).toEqual([
      [500, 0],
      [0, -1],
    ]);
    expect(outwardNormal([0, 0], [1000, 0], 0, 500, false)[1]).toEqual([-0, 1]);
  });
});

describe("double precision helpers (SPEC 3.6)", () => {
  // Values from mpmath at 300 bits, rounded once. glibc (the reference's libm) returns the neighbor.
  it("trigonometric functions are correctly rounded", () => {
    expect(sin(0.36579756219756376)).toBe(0.3576942026689856);
    expect(cos(2.8179572807093223)).toBe(-0.9480855813474068);
    expect(asin(0.10429469497648602)).toBe(0.10448470206872822);
    expect(acos(-0.6391654147339665)).toBe(2.264208913754285);
    expect(atan2(0.38851168153614335, 1.7472291781346687)).toBe(0.21879903715744567);
    expect(sin(Math.PI)).toBe(1.2246467991473532e-16);
    expect(atan2(0, -1)).toBe(Math.PI);
  });

  it("hypot agrees with CPython's math.hypot", () => {
    expect(hypot(1234.5678, 8765.4321)).toBe(8851.94654031006);
    expect(hypot(3, 4)).toBe(5);
    expect(hypot(0.1, 0.2)).toBe(0.223606797749979);
  });
});
