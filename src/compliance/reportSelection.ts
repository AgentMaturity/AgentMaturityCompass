import { z } from "zod";
import { STATIONS, STATION_TITLES } from "../domains/stations.js";
import { parseWindowToMs } from "../utils/time.js";
import { complianceFrameworkFamilies, frameworkChoices } from "./frameworks.js";
import { frameworkAliases } from "./frameworks/aliases.js";
import { FRAMEWORK_STATIONS } from "./stationTags.js";

export function complianceChoices() {
  return {
    frameworks: complianceFrameworkFamilies.map(({ framework, displayName }) =>
      ({ id: framework, name: displayName, stations: FRAMEWORK_STATIONS[framework] })),
    stations: STATIONS.map(id => ({ id, name: STATION_TITLES[id] })),
  };
}

const framework = z.string().trim().transform((name, ctx) => {
  const alias = name.toLowerCase();
  const canonical = Object.hasOwn(frameworkAliases, alias) ? frameworkAliases[alias] : name.toUpperCase().replaceAll("-", "_");
  const match = frameworkChoices().find(id => id === canonical);
  if (match) return match;
  ctx.addIssue({ code: "custom", message: "Choose a listed framework." });
  return z.NEVER;
});

const duration = z.string().trim().refine(value => {
  try { return Number.isSafeInteger(parseWindowToMs(value)); } catch { return false; }
}, "Choose a positive time window in days, hours or minutes.");
const agentId = z.string().trim().min(1).optional();

export const fleetSelection = z.strictObject({ framework, station: z.enum(STATIONS).optional(), window: duration });
const agentSelection = fleetSelection.extend({ agentId });
export const reportSelection = agentSelection.extend({ outFile: z.string().trim().min(1), format: z.enum(["json", "md"]).optional() });
export const reportComparison = z.strictObject({ reportA: z.string().trim().min(1), reportB: z.string().trim().min(1) });

/** An absent choice can take a documented default. A supplied choice must be unambiguous. */
export function complianceQuery(query: URLSearchParams, kind: "agent" | "fleet") {
  let windowEndTs: number | undefined;
  const args: Record<string, string> = { framework: "SOC2", window: kind === "agent" ? "14d" : "30d" };
  for (const key of query.keys()) {
    if (kind === "fleet" && key === "windowEndTs" && query.getAll(key).length === 1) {
      const value = query.get(key)!;
      if (!/^[1-9][0-9]{0,15}$/.test(value) || Number(value) > Date.now()) {
        return { ok: false, error: "Use the report's end time in milliseconds." } as const;
      }
      windowEndTs = Number(value);
      continue;
    }
    if (query.getAll(key).length !== 1 || !Object.hasOwn(kind === "agent" ? agentSelection.shape : fleetSelection.shape, key)) {
      return { ok: false, error: "Use one value per supported report option." } as const;
    }
    args[key] = query.get(key)!;
  }
  const result = agentSelection.safeParse(args);
  if (!result.success) return { ok: false, error: result.error.issues[0]?.message ?? "Invalid report selection." } as const;
  return { ok: true, data: { ...result.data, windowEndTs } } as const;
}
