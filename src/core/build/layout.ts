import { joTenths } from "../num/area.ts";
import { type BuildIssue, drv } from "./issues.ts";
import type { BuildRuleset } from "./ruleset.ts";
import type { SpaceOutput } from "./spaces.ts";

export type KitchenType = "R" | "K" | "DK" | "LDK";

export interface KitchenOutput {
  readonly type: KitchenType;
  readonly declared: Exclude<KitchenType, "R">;
  readonly spaces: readonly string[];
  readonly jo: number;
}

export interface LayoutOutput {
  readonly habitable: number;
  readonly service: number;
  readonly kitchen?: KitchenOutput;
  readonly code: string | null;
}

export function idsOfKinds(spaces: readonly SpaceOutput[], kinds: readonly string[]): string[] {
  return kinds.flatMap((k) => spaces.filter((s) => s.kind === k).map((s) => s.space));
}

function downgrade(declared: KitchenOutput["declared"], jt: bigint, ldkMin: bigint, dkMin: bigint): KitchenType {
  if (declared === "LDK" && jt >= ldkMin) return "LDK";
  if (declared !== "K" && jt >= dkMin) return "DK";
  return "K";
}

export function layout(unitId: string, spaces: readonly SpaceOutput[], rules: BuildRuleset, issues: BuildIssue[]): LayoutOutput {
  const n = idsOfKinds(spaces, rules.habitableKinds).length;
  const s = idsOfKinds(spaces, rules.serviceKinds).length;
  if (n === 0) {
    issues.push(drv("DRV-02", [unitId], "no habitable room, so there is no madori notation"));
    return { habitable: 0, service: s, code: null };
  }
  const kit = idsOfKinds(spaces, rules.kitchenKinds);
  const byId = new Map(spaces.map((x) => [x.space, x]));
  const letters = new Set(kit.flatMap((id) => [...byId.get(id)!.kind.toUpperCase()]));
  let kitchen: KitchenOutput | undefined;
  if (letters.has("K")) {
    const declared = letters.has("L") ? "LDK" : letters.has("D") ? "DK" : "K";
    const jt = joTenths(
      kit.reduce((sum, id) => sum + BigInt(byId.get(id)!.area_mm2), 0n),
      rules.tatamiMm2,
    );
    const key = n <= 1 ? "single" : "multi";
    const type = downgrade(declared, jt, rules.ldkMinJoTenths[key], rules.dkMinJoTenths[key]);
    kitchen = { type, declared, spaces: kit, jo: Number(jt) / 10 };
    if (type !== declared) {
      issues.push(
        drv("DRV-03", [unitId, ...kit], `${declared} is below its size threshold and is shown as ${type} (${Number(jt) / 10} jo)`),
      );
    }
  }
  const suffix = s === 0 ? "" : s === 1 ? "+S" : `+${s}S`;
  return { habitable: n, service: s, ...(kitchen ? { kitchen } : {}), code: `${n}${kitchen?.type ?? "R"}${suffix}` };
}
