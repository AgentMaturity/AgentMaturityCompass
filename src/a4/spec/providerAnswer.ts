/**
 * The answer that names the AI of an agent. It stands alone, because the list of agents reads it too: from there nothing may
 * lead to the producers of Setup (src/a4/stages/), which the stand-alone API cannot hold (scripts/build-standalone-api.mjs).
 */
import { STUDIO_NATIVE_PROVIDERS as NATIVE_PROVIDERS } from "../../llm/studioProviders.js";

/** `stub`, or `provider:model` for a model-requiring provider; null when it names no native provider. */
export function parseProvider(value: unknown): { provider: (typeof NATIVE_PROVIDERS)[number]; model: string | null } | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return null;
  const at = text.indexOf(":");
  const provider = (at < 0 ? text : text.slice(0, at)).trim();
  const model = at < 0 ? null : text.slice(at + 1).trim() || null;
  if (!(NATIVE_PROVIDERS as readonly string[]).includes(provider) || (provider === "stub" && model !== null) || (provider !== "stub" && model === null)) return null;
  if (model !== null && (model.length > 200 || /[\x00-\x1f\x7f]/.test(model))) return null;
  return { provider: provider as (typeof NATIVE_PROVIDERS)[number], model };
}
