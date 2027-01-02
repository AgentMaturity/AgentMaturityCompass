/** The settings of src/settings/register/fine.ts in one chat. The program of the chat reads them from its signed record (./answers.ts). */
import { FINE_LIMITS, fineRule, type FineName, type FineValues } from "../../llm/fineValues.js";
import type { SettingValue } from "../settingTypes.js";
import type { ChatAi, ChatOptions } from "./option.js";

export const FINE_IDS = { "chat.temperature": "temperature", "chat.top-p": "topP", "chat.top-k": "topK", "chat.seed": "seed" } as const satisfies Record<string, FineName>;

const NOTHING = { values: [], known: [] } as const;
function takes(name: FineName, { provider, model, tools, effort }: ChatAi) {
  const rule = fineRule(name, { provider, model, thinks: effort !== "off" });
  if (!rule.takes || tools === "web") return { ...NOTHING, ...(rule.takes || rule.never ? { never: true as const } : {}), why: rule.takes ? "A chat with the web takes no fine values." : rule.why };
  if (rule.max === undefined) return undefined;
  const { min, step } = FINE_LIMITS[name], most = Math.round((rule.max - min) / step), perStep = Math.round(1 / step);
  const values = Array.from({ length: most + 1 }, (_, i) => (Math.round(min * perStep) + i) / perStep);
  return { values, known: values, why: `This AI takes at most ${rule.max}.` };
}

const option = (name: FineName) => ({ takes: (ai: ChatAi) => takes(name, ai), program: (): Record<string, never> => ({}) });
export const FINE: ChatOptions = { "chat.temperature": option("temperature"), "chat.top-p": option("topP"), "chat.top-k": option("topK"), "chat.seed": option("seed") };

export const fineValues = (get: (id: keyof typeof FINE_IDS) => SettingValue | null): FineValues =>
  Object.fromEntries(Object.entries(FINE_IDS).flatMap(([id, name]) => { const value = get(id as keyof typeof FINE_IDS); return typeof value === "number" ? [[name, value]] : []; }));
