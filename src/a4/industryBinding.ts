import { A4StoreError } from "./a4Store.js";
import type { A4ReadinessState } from "./a4Readiness.js";
import { industryStarter } from "./industryStarters.js";
import { getPackById } from "../domains/industryPacks.js";
import { listValue, textValue } from "./spec/aspire.js";

/** A selected pack is part of the signed project. A partial questionnaire may leave answers open, never lower the floor. */
export function checkIndustryBinding(state: A4ReadinessState, values: ReadonlyMap<string, unknown>) {
  const selected = state.chain.find(link => link.kind === "CREATED")?.body.industryPack;
  if (selected === undefined) return null;
  const binding = selected as { id?: unknown; digest?: unknown; stationId?: unknown };
  const pack = binding && typeof binding.id === "string" ? getPackById(binding.id) : null;
  const starter = pack ? industryStarter(pack) : null;
  if (!starter || starter.digest !== binding.digest || starter.stationId !== binding.stationId)
    throw new A4StoreError(409, "A4_PACK_CHANGED", "The original Industry Pack has changed. Review the current pack in a new project.");
  const tier = textValue(values.get("riskTier"));
  const levels = ["low", "med", "high", "critical"];
  if ((values.has("riskTier") && levels.indexOf(tier ?? "") < levels.indexOf(starter.riskTier)) ||
      (values.has("governance") && starter.governance === "regulated" && textValue(values.get("governance")) !== "regulated") ||
      (values.has("stations") && listValue(values.get("stations"))[0] !== starter.stationId)) {
    throw new A4StoreError(409, "A4_PACK_FLOOR",
      `Keep ${starter.stationId} first, with ${starter.riskTier} risk or higher and ${starter.governance} governance for this pack.`);
  }
  return { id: starter.id, stationId: starter.stationId, digest: starter.digest, name: starter.name, version: starter.version ?? null };
}
