// SITE-01 to SITE-04, EXT-01 (SPEC 4.7, 10.3).
//
// Contract: `siteIssues(model)` returns the issues of these codes only. Buildings are moved onto the
// site with their `placement` after units are moved onto their floors (`placedRegion`). Exact predicates
// only (SPEC 8.2, D8).

import type { DataMap } from "../evaluate/data.ts";
import { GRID, type Point } from "../geom/arc.ts";
import { type IPoint, type IRegion, isSimpleRing, segmentWithin } from "../geom/exact.ts";
import type { Rotation } from "../geom/transform.ts";
import { placedRegion, storeyShapes } from "./building.ts";
import { type Issue, issue } from "./issue.ts";
import { type BuildingModel, type DocModel, placementOf, placeRegion, unitTypeOf } from "./model.ts";

export function siteIssues(m: DocModel): Issue[] {
  const out: Issue[] = [];
  fudosanIds(m, out);
  const site = m.doc.site as DataMap | undefined;
  const placed = m.buildings.filter((b) => Object.hasOwn(b.data, "placement"));
  if (site === undefined) {
    if (placed.length > 0) out.push(issue("SITE-02", "a building placement on the site needs a site"));
    return out;
  }
  const boundary = site.boundary as readonly (readonly [bigint, bigint])[] | undefined;
  const roads = (site.roads ?? []) as readonly DataMap[];
  if (boundary === undefined) {
    if (roads.length > 0) out.push(issue("SITE-01", "site.roads needs site.boundary"));
    return out;
  }
  roads.forEach((rd, i) => {
    if ((rd.boundary_edge as bigint) >= BigInt(boundary.length)) {
      out.push(issue("SITE-01", `site.roads[${i}]: the site has no edge ${rd.boundary_edge} (it has ${boundary.length})`));
    }
  });

  const ring = boundary.map(grid);
  const region: IRegion = [ring];
  if (!isSimpleRing(ring)) out.push(issue("SITE-03", "the site boundary intersects itself"));
  for (const pk of (site.parking ?? []) as readonly DataMap[]) {
    const pts = pk.boundary as readonly (readonly [bigint, bigint])[] | undefined;
    if (pts !== undefined && !within([pts.map(grid)], region)) {
      out.push(issue("SITE-03", `parking ${pk.id as string} extends outside the site`));
    }
  }
  for (const b of placed) {
    const pl = b.data.placement as DataMap;
    const rotation = Number(pl.rotation_deg as bigint) as Rotation;
    const [ox, oy] = pl.origin as readonly [bigint, bigint];
    const origin: Point = [Number(ox), Number(oy)];
    if (!footprints(b).every((fp) => within(placeRegion(fp, false, rotation, origin), region))) {
      out.push(issue("SITE-04", `building ${b.id} extends outside the site`));
    }
  }
  return out;
}

function grid([x, y]: readonly [bigint, bigint]): IPoint {
  return [x * BigInt(GRID), y * BigInt(GRID)];
}

// The site has a single ring, so a region lies in it exactly when every edge of the region does.
function within(inner: IRegion, site: IRegion): boolean {
  return inner.every((ring) => ring.every((p, i) => segmentWithin(p, ring[(i + 1) % ring.length]!, site)));
}

// The building's spaces in building coordinates: the building floors and the placed units, or, without
// floors, the one unit whose coordinates the building uses (SPEC 4.6, as for the roof).
function footprints(b: BuildingModel): IRegion[] {
  if (b.floors !== undefined) {
    const common = b.floors.flatMap((f) =>
      [...f.plane.spaces.keys()].flatMap((s) => {
        const shape = f.plane.shape(s);
        return shape === undefined ? [] : [shape.region];
      }),
    );
    const units = b.units.flatMap((u) => {
      const t = unitTypeOf(b, u);
      const pl = placementOf(u);
      if (t === undefined || pl === undefined) return [];
      return storeyShapes(t).flat().map(({ shape }) => placedRegion(shape, pl.mirror, pl.rotation, pl.origin));
    });
    return [...common, ...units];
  }
  if (b.units.length !== 1) return [];
  const u = b.units[0]!;
  const t = unitTypeOf(b, u);
  if (t === undefined) return [];
  return storeyShapes(t).flat().map(({ shape }) => placedRegion(shape, u.mirror === true, 0, [0, 0]));
}

// EXT-01: a fudosan ID names one property, so no two elements (the site's parcels, a building, a unit)
// carry the same one (SPEC 10.3).
function fudosanIds(m: DocModel, out: Issue[]): void {
  const owners = new Map<string, Map<DataMap, string>>();
  const add = (id: unknown, element: DataMap, label: string) => {
    if (typeof id !== "string") return;
    owners.set(id, (owners.get(id) ?? new Map()).set(element, label));
  };
  const site = m.doc.site as DataMap | undefined;
  const ext = (d: DataMap | undefined) => d?.external_ids as DataMap | undefined;
  for (const id of (ext(site)?.fudosan_ids ?? []) as readonly string[]) add(id, site!, `site ${site!.id as string}`);
  for (const b of m.buildings) {
    add(ext(b.data)?.fudosan_id, b.data, `building ${b.id}`);
    for (const u of b.units) add(ext(u)?.fudosan_id, u, `unit ${u.id as string}`);
  }
  for (const [id, who] of owners) {
    if (who.size > 1) {
      out.push(issue("EXT-01", `fudosan ID ${id} is on more than one element (${[...who.values()].join(", ")})`));
    }
  }
}
