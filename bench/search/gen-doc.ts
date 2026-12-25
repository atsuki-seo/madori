import type { Data, Document } from "../../src/core/index.ts";
import {
  type Cells,
  CELL_MM,
  cornerGrid,
  type CornerGrid,
  type GenKnobs,
  generateLayout,
  type Layout,
  layoutShape,
  type Side,
} from "./gen-layout.ts";
import { type Rng, SPACE_GROUP } from "./model.ts";

export { generateLayout, layoutShape };
export type { GenKnobs, Layout };

type Obj = { [key: string]: Data };
type Pt = readonly [number, number];
type Pt2 = Pt;

interface EdgeRec {
  readonly id: string;
  readonly p: Pt;
  readonly q: Pt;
  readonly spaces: number[];
  readonly horizontal: boolean;
  flip: boolean;
  virtualLink: number;
  used: boolean;
}

const AMENITIES = ["auto_lock", "delivery_box", "elevator", "bicycle_parking", "motorcycle_parking", "parking", "garbage_station_24h", "security_camera", "internet_free", "resident_manager"];
const WINDOW_STYLES = ["sliding", "casement", "fixed", "double_hung"];
const CEILING_MM = 2400;

const big = (n: number) => BigInt(n);
const mm = (cells: number) => cells * CELL_MM;
const point = (p: Pt): Data => [big(mm(p[0])), big(mm(p[1]))];

function boundary(r: Cells, grid: CornerGrid): Pt[] {
  const on = (line: readonly number[] | undefined, keep: (v: number) => boolean) => (line ?? []).filter(keep);
  const out: Pt[] = [];
  for (const x of on(grid.horiz.get(r.y0), (v) => v >= r.x0 && v <= r.x1)) out.push([x, r.y0]);
  for (const y of on(grid.vert.get(r.x1), (v) => v > r.y0 && v <= r.y1)) out.push([r.x1, y]);
  for (const x of on(grid.horiz.get(r.y1), (v) => v >= r.x0 && v < r.x1).reverse()) out.push([x, r.y1]);
  for (const y of on(grid.vert.get(r.x0), (v) => v > r.y0 && v < r.y1).reverse()) out.push([r.x0, y]);
  return out;
}

const lessPt = (a: Pt, b: Pt) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const lengthMm = (e: EdgeRec) => mm(Math.abs(e.q[0] - e.p[0]) + Math.abs(e.q[1] - e.p[1]));

// SPEC 4.2: the left side of from -> to; edges are stored from the lesser point, so the left space of a
// horizontal edge is the one above it and of a vertical edge the one to its west.
const isLeft = (r: Cells, e: EdgeRec) => (e.horizontal ? r.y0 === e.p[1] : r.x1 === e.p[0]);

export function generateDocument(knobs: GenKnobs, rng: Rng): Document {
  const layout = generateLayout(knobs, rng);
  const { spaces } = layout;
  const rects: readonly Cells[] = spaces;
  const grid = cornerGrid(rects);
  const unknown = () => rng.float() < knobs.unknownRate;
  const group = (i: number) => SPACE_GROUP[spaces[i]!.kind];
  const spaceId = (i: number) => `s${i}`;

  const nodeIds = new Map<string, string>();
  const nodes: Obj = {};
  const node = (p: Pt) => {
    const key = `${p[0]},${p[1]}`;
    let id = nodeIds.get(key);
    if (id === undefined) {
      id = `n${nodeIds.size}`;
      nodeIds.set(key, id);
      nodes[id] = point(p);
    }
    return id;
  };

  const edgeByKey = new Map<string, EdgeRec>();
  const edgeList: EdgeRec[] = [];
  const spaceNodes: string[][] = [];
  rects.forEach((r, i) => {
    const ring = boundary(r, grid);
    spaceNodes.push(ring.map(node));
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % ring.length]!;
      const [p, q] = lessPt(a, b) ? [a, b] : [b, a];
      const key = `${p[0]},${p[1]},${q[0]},${q[1]}`;
      let e = edgeByKey.get(key);
      if (e === undefined) {
        e = { id: `e${edgeList.length}`, p, q, spaces: [], horizontal: p[1] === q[1], flip: false, virtualLink: -1, used: false };
        edgeByKey.set(key, e);
        edgeList.push(e);
      }
      e.spaces.push(i);
    });
  });

  const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const edgesOfPair = new Map<string, EdgeRec[]>();
  const edgesOfSpace: EdgeRec[][] = rects.map(() => []);
  for (const e of edgeList) {
    for (const s of e.spaces) edgesOfSpace[s]!.push(e);
    if (e.spaces.length === 2) {
      const k = pairKey(e.spaces[0]!, e.spaces[1]!);
      const l = edgesOfPair.get(k);
      if (l === undefined) edgesOfPair.set(k, [e]);
      else l.push(e);
    }
  }
  const orient = (e: EdgeRec, leftSpace: number) => {
    e.flip = !isLeft(rects[leftSpace]!, e);
  };
  const virtualOrder: EdgeRec[] = [];
  layout.links.forEach((l, li) => {
    if (!l.virtual) return;
    const es = edgesOfPair.get(pairKey(l.a, l.b))!;
    es.sort((x, y) => (x.horizontal ? x.p[0] - y.p[0] : x.p[1] - y.p[1]));
    for (const e of es) {
      e.virtualLink = li;
      orient(e, l.a);
      virtualOrder.push(e);
    }
  });

  const apartment = layout.apartmentLike;
  const cornerValue = rng.float() < 0.3;
  const beyondOf = (e: EdgeRec): string => {
    const side: Side = e.horizontal ? (e.p[1] === 0 ? "S" : "N") : e.p[0] === 0 ? "W" : "E";
    if (!apartment) return "outdoor";
    if (side === "N") return "common_area";
    if (side === "W") return "other_unit";
    if (side === "E") return cornerValue ? "outdoor" : "other_unit";
    return "outdoor";
  };

  const edgeDocs = new Map<EdgeRec, Obj>();
  for (const e of edgeList) {
    const base: Obj = { id: e.id, from: "", to: "", kind: "wall" };
    if (e.virtualLink >= 0) base.kind = "virtual";
    else if (e.spaces.length === 1 && group(e.spaces[0]!) === "outdoor") {
      base.kind = "railing";
      base.railing = { height_mm: 1100n, type: "parapet" };
    } else {
      const wall: Obj = {};
      if (!unknown()) wall.thickness_mm = big(e.spaces.length === 2 ? 100 : 150 + 50 * rng.int(0, 2));
      if (e.spaces.length === 1) wall.beyond = beyondOf(e);
      if (Object.keys(wall).length > 0) base.wall = wall;
    }
    edgeDocs.set(e, base);
  }

  const openings: Obj[] = [];
  const pickSegment = (candidates: readonly EdgeRec[]) => {
    const free = candidates.filter((e) => !e.used);
    return rng.pick(free);
  };
  const doorWidth = (e: EdgeRec) => Math.min(800, lengthMm(e) - 200);
  const place = (e: EdgeRec, kind: string, width: number, offset: number, height: number | undefined, extra: Obj): Obj => {
    e.used = true;
    const o: Obj = { id: `o${openings.length}`, edge: e.id, kind, offset_mm: big(offset), width_mm: big(width), ...extra };
    if (height !== undefined) o.height_mm = big(height);
    openings.push(o);
    return o;
  };
  const doorOffset = (e: EdgeRec, width: number) => {
    const hi = lengthMm(e) - width - 100;
    return 100 + Math.floor(rng.float() * (hi - 100 + 1));
  };
  for (const l of layout.links) {
    if (l.virtual) continue;
    if (l.b === -1) {
      const cands = (edgesOfSpace[l.a] ?? []).filter((e) => e.horizontal && e.p[1] === layout.height && e.spaces.length === 1);
      const e = pickSegment(cands);
      orient(e, l.a);
      const w = doorWidth(e);
      place(e, "door", w, doorOffset(e, w), 2000, { door: { leaf: "single", into: "exterior", hinge: rng.pick(["from", "to"]), role: "entrance" } });
      continue;
    }
    const e = pickSegment(edgesOfPair.get(pairKey(l.a, l.b))!);
    orient(e, l.a);
    const w = doorWidth(e);
    const off = doorOffset(e, w);
    const into = spaceId(rng.pick([l.a, l.b]));
    const outdoor = group(l.a) === "outdoor" || group(l.b) === "outdoor";
    const roll = rng.float();
    if (outdoor || roll < 0.25) place(e, "sliding_door", w, off, 2000, { sliding_door: { style: rng.pick(["single", "double"]), role: "interior" } });
    else if (roll < 0.35) place(e, "folding_door", w, off, 1900, { folding_door: { into, panels: big(rng.int(2, 4)) } });
    else if (roll < 0.45) place(e, "passage", w, off, 2000, {});
    else {
      const leaf = rng.pick(["single", "single", "single", "double", "unequal"]);
      const door: Obj = { leaf, into, role: "interior" };
      if (leaf !== "double") door.hinge = rng.pick(["from", "to"]);
      place(e, "door", w, off, 2000, { door });
    }
  }

  const sideEdges = (i: number, side: Side) => {
    const r = rects[i]!;
    return edgesOfSpace[i]!.filter((e) =>
      side === "S" ? e.horizontal && e.p[1] === r.y0 : side === "N" ? e.horizontal && e.p[1] === r.y1 : side === "W" ? !e.horizontal && e.p[0] === r.x0 : !e.horizontal && e.p[0] === r.x1,
    );
  };
  for (const w of layout.windows) {
    for (const e of sideEdges(w.space, w.side)) {
      if (e.used || e.virtualLink >= 0) continue;
      const toBalcony = e.spaces.length === 2;
      const width = lengthMm(e) - 300;
      const win: Obj = { style: toBalcony ? "sliding" : rng.pick(WINDOW_STYLES), glazing: rng.pick(["single", "double", "triple"]) };
      win.sill_mm = toBalcony ? 0n : 900n;
      const height = toBalcony ? 2000 : 1100;
      place(e, "window", width, 150, unknown() ? undefined : height, { window: win });
    }
  }

  const fixtures: Obj[] = [];
  const addFixture = (i: number, kind: string, base: Pt2, spec: Obj) => {
    const r = rects[i]!;
    const width = Math.min(base[0], mm(r.x1 - r.x0) - 100);
    const depth = Math.min(base[1], mm(r.y1 - r.y0) - 100);
    if (width < 200 || depth < 200) return;
    fixtures.push({
      id: `f${fixtures.length}`,
      kind,
      space: spaceId(i),
      center: [big(((r.x0 + r.x1) * CELL_MM) / 2), big(((r.y0 + r.y1) * CELL_MM) / 2)],
      size: { width_mm: big(width), depth_mm: big(depth) },
      front_deg: 90n,
      spec,
    });
  };

  const equipment: Obj[] = [];
  const addEquipment = (type: string, mount: Obj, extra: Obj = {}) => {
    equipment.push({ id: `q${equipment.length}`, type, mount, ...extra });
  };
  const wallMount = (i: number, heightMm: number): Obj | undefined => {
    const free = edgesOfSpace[i]!.filter((e) => !e.used && e.virtualLink < 0 && edgeDocs.get(e)!.kind === "wall" && lengthMm(e) >= 600);
    if (free.length === 0) return undefined;
    const e = rng.pick(free);
    const len = lengthMm(e);
    return { kind: "wall", edge: e.id, face: spaceId(i), offset_mm: big(300 + Math.floor(rng.float() * (len - 600 + 1))), height_mm: big(heightMm) };
  };
  const center = (i: number): Data => {
    const r = rects[i]!;
    return [big((r.x0 + r.x1) * (CELL_MM / 2)), big((r.y0 + r.y1) * (CELL_MM / 2))];
  };
  const bandsOf = () => rng.pick([["terrestrial"], ["terrestrial", "bs"], ["terrestrial", "bs", "cs"], ["terrestrial", "catv"]]);

  let aircons = 0;
  let firstKitchen = true;
  spaces.forEach((s, i) => {
    const g = group(i);
    if (g === "habitable" || g === "kitchen") {
      addEquipment("light", { kind: "ceiling", space: spaceId(i), at: center(i) }, { spec: { kind: rng.pick(["ceiling_socket", "downlight"]) } });
      const outlet = wallMount(i, 250);
      if (outlet !== undefined) addEquipment("outlet", outlet, { spec: { gangs: big(rng.int(1, 3)), grounding: "none", voltage: 100n } });
      if (rng.float() < 0.5) addEquipment("fire_alarm", { kind: "ceiling", space: spaceId(i), at: center(i) }, { spec: { sensor: rng.pick(["smoke", "heat"]) } });
    }
    if (g === "habitable") {
      if (aircons === 0 || rng.float() < 0.7) {
        const mount = wallMount(i, 2100) ?? { kind: "space", space: spaceId(i) };
        const status = rng.pick(["installed", "installed", "ready", "left_behind"]);
        addEquipment("aircon", mount, status === "installed" && rng.float() < 0.5 ? {} : { status });
        aircons++;
      }
      if (rng.float() < 0.4) {
        const mount = wallMount(i, 250);
        if (mount !== undefined) addEquipment("tv_outlet", mount, { spec: { bands: bandsOf() } });
      }
      if (rng.float() < 0.3) {
        const mount = wallMount(i, 250);
        if (mount !== undefined) addEquipment("optical_outlet", mount);
      }
      if (rng.float() < 0.15) addEquipment("floor_heating", { kind: "space", space: spaceId(i) });
    }
    if (g === "kitchen") {
      if (firstKitchen) addFixture(i, "cooktop", [450, 500], { fuel: rng.pick(["ih", "gas"]), burners: big(rng.int(1, 3)) });
      firstKitchen = false;
      if (rng.float() < 0.3) addEquipment("dishwasher", { kind: "space", space: spaceId(i) });
      if (rng.float() < 0.2) addEquipment("water_purifier", { kind: "space", space: spaceId(i) });
    }
    if (s.kind === "toilet") addFixture(i, "toilet", [400, 650], { warm_water_washing: rng.float() < 0.7 });
    if (s.kind === "bathroom") {
      addFixture(i, "bathtub", [1600, 700], { reheating: rng.float() < 0.5 });
      if (rng.float() < 0.3) addEquipment("bathroom_dryer", { kind: "ceiling", space: spaceId(i), at: center(i) });
    }
    if (s.kind === "toilet" || s.kind === "bathroom") addEquipment("ventilation_fan", { kind: "ceiling", space: spaceId(i), at: center(i) });
  });
  if (rng.float() < 0.4) {
    const mount = wallMount(layout.entrance, 1400);
    if (mount !== undefined) addEquipment("intercom", mount, { spec: { tv_monitor: rng.float() < 0.5 } });
  }

  const edges: Obj[] = [];
  const emit = (e: EdgeRec) => {
    const d = edgeDocs.get(e)!;
    d.from = node(e.flip ? e.q : e.p);
    d.to = node(e.flip ? e.p : e.q);
    edges.push(d);
  };
  const emitted = new Set<EdgeRec>();
  for (const e of virtualOrder) {
    emitted.add(e);
    emit(e);
  }
  for (const e of edgeList) if (!emitted.has(e)) emit(e);

  const spaceDocs: Obj[] = spaces.map((s, i) => {
    const d: Obj = { id: spaceId(i), kind: s.kind, boundary: spaceNodes[i]! };
    if (s.kind === "japanese") d.floor_finish = "tatami";
    else if (group(i) === "habitable" || group(i) === "kitchen") d.floor_finish = rng.pick(["flooring", "cushion_floor"]);
    if (s.kind === "bathroom") d.spec = { unit_bath_size: rng.pick(["1216", "1616", "1620"]) };
    return d;
  });

  const level: Obj = {
    id: "lv1",
    name: "1F",
    kind: "storey",
    order: 0n,
    default_ceiling_height_mm: big(CEILING_MM),
    nodes,
    edges,
    spaces: spaceDocs,
    openings,
    fixtures,
    equipment,
  };

  const floorsAbove = apartment ? rng.int(2, 12) : rng.int(1, 3);
  const floor = apartment ? rng.int(1, floorsAbove) : 1;
  const unit: Obj = { id: "u1", type: "t1", mirror: rng.float() < 0.3, floor: big(floor), north_deg: big(rng.int(0, 359)) };
  if (!unknown()) unit.corner = apartment ? cornerValue : false;
  const walks = Array.from({ length: rng.int(1, 3) }, (_, k) => ({ station: `station_${k}`, walk_min: big(rng.int(1, 30)) }));
  const building: Obj = {
    id: "b1",
    kind: apartment ? rng.pick(["mansion", "apartment"]) : rng.pick(["detached", "terraced", "townhouse", "other"]),
    structure: rng.pick(["rc", "src", "s", "w"]),
    floors_above: big(floorsAbove),
    built: `${rng.int(1980, 2025)}-${String(rng.int(1, 12)).padStart(2, "0")}`,
    amenities: AMENITIES.filter(() => rng.float() < 0.3),
    unit_types: [{ id: "t1", equipment: [{ id: "vent24", type: "ventilation_24h", mount: { kind: "unit" } }], levels: [level] }],
    units: [unit],
  };
  return {
    madori: "1.0",
    listing: {
      target: { kind: "unit", ref: "u1" },
      transaction: "rent",
      rent: { rent_yen: big(30000 + 1000 * rng.int(0, 450)) },
      access: walks.map((w) => ({ ...w })),
    },
    buildings: [building],
  };
}
