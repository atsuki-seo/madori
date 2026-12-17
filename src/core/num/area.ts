import { floorDivInt } from "./rational.ts";

export function joTenths(areaMm2: bigint, tatamiMm2: bigint): bigint {
  return floorDivInt(areaMm2 * 10n, tatamiMm2);
}

export function tsuboHundredths(areaMm2: bigint, tsuboPerM2x10000: bigint): bigint {
  return floorDivInt(areaMm2 * tsuboPerM2x10000, 10n ** 8n);
}
