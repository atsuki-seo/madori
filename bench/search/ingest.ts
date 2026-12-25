import { build, type Data, type Document } from "../../src/core/index.ts";
import { EXTERIOR, FEATURES, type Dir8, type Shape, type UnitRecord } from "./model.ts";

const asNumber = (v: Data | undefined): number | null => (typeof v === "bigint" ? Number(v) : null);

function listingOf(doc: Document): { unit: string | null; rentYen: number | null; walkMin: number | null } {
  const listing = doc.listing;
  if (listing === null || typeof listing !== "object" || Array.isArray(listing) || listing === undefined) return { unit: null, rentYen: null, walkMin: null };
  const l = listing as { [key: string]: Data };
  const target = l.target as { [key: string]: Data } | undefined;
  const rent = l.rent as { [key: string]: Data } | undefined;
  const access = (l.access ?? []) as readonly { [key: string]: Data }[];
  const walks = access.map((a) => asNumber(a.walk_min)).filter((w): w is number => w !== null);
  return {
    unit: target?.kind === "unit" ? (target.ref as string) : null,
    rentYen: asNumber(rent?.rent_yen),
    walkMin: walks.length > 0 ? Math.min(...walks) : null,
  };
}

export function ingestDocument(doc: Document, firstId: number): UnitRecord[] {
  const built = build(doc);
  if (!built.ok) throw new Error(`invalid document: ${built.items.map((i) => `${i.code} ${i.message}`).join("; ")}`);
  const listing = listingOf(doc);
  return built.result.units.map((u, k) => {
    const mine = listing.unit === u.unit;
    const installed = new Set(u.features.filter((f) => f.status === undefined || f.status === "installed").map((f) => f.code));
    const index = new Map<string, number>([[EXTERIOR, 0]]);
    u.spaces.forEach((s, i) => index.set(s.space, i + 1));
    const shape: Shape = {
      kinds: [EXTERIOR, ...u.spaces.map((s) => s.kind)],
      links: u.connections.map((c) => [index.get(c.between[0])!, index.get(c.between[1])!] as const),
    };
    return {
      id: firstId + k,
      layout: u.layout.code,
      habitable: u.layout.habitable,
      floorAreaMm2: u.area.floor_area_mm2,
      dir8: (u.facing?.dir8 ?? null) as Dir8 | null,
      corner: u.corner.value,
      topFloor: u.floors.top_floor,
      floor: u.floors.storeys[0]?.number ?? null,
      rentYen: mine ? listing.rentYen : null,
      walkMin: mine ? listing.walkMin : null,
      features: FEATURES.filter((code) => installed.has(code)),
      shape,
    };
  });
}
