import type { Data, DataMap } from "./index.ts";

export function field(d: DataMap | undefined, key: string): Data | undefined {
  return d !== undefined && Object.hasOwn(d, key) ? d[key] : undefined;
}

export function list(d: DataMap | undefined, key: string): readonly DataMap[] {
  return (field(d, key) ?? []) as readonly DataMap[];
}
