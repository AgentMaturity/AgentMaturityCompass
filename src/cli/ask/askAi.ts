/** Which AI `amc ask` asks: the one that was named, else the one of the record that goes on, else the person's own first AI. */
import { nativeRouteDefaults } from "../../llm/nativeRouteDefaults.js";
import { parseRequestHeaderMeta } from "../../session/requestHeaderMeta.js";
import { summarizeNativeSessions } from "../../session/latestSession.js";
import { assertSessionContinuationControls } from "../../session/sessionContinuationControls.js";
import { loadSessionEventHistory, type SessionEventHistory } from "../../session/sessionEventHistory.js";
import { resolveChatSetup, type ChatSetupDeps } from "../../setup/nativeChatSetup.js";
import { NATIVE_FIRST_USE_PROVIDERS } from "../../setup/nativeFirstUseGuide.js";
import { isPrivateChat, PRIVATE_COPY } from "../../setup/nativeChatOpening.js";
import { studioProxyProblem } from "../../studio/firmProxy.js";
import { assertMonth } from "../../studio/personMonth.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { aiName } from "../../you/aboutYouCompanies.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { ASK_WITH, AskRefusal, NO_AI, NO_KEY, NO_MODEL, NO_RECORD, NOTHING_EARLIER, UNKNOWN_AI } from "./askWords.js";

export interface AskAi { readonly provider: string; readonly model: string | null }
export interface EarlierRecord { readonly id: string; readonly ai: AskAi | null }

/** What `--ai` takes back: "ollama/llama3.2". */
export const aiAsTyped = ({ provider, model }: AskAi): string => model === null ? provider : `${provider}/${model}`;
/** What a person reads: "Claude (claude-opus-4-5)". */
export const aiInWords = ({ provider, model }: AskAi): string => model === null || provider === "stub" ? aiName(provider) : `${aiName(provider)} (${model})`;

export function splitAi(typed: string): { readonly provider: string; readonly model?: string } {
  const slash = typed.indexOf("/");
  return slash < 0 ? { provider: typed.trim() } : { provider: typed.slice(0, slash).trim(), model: typed.slice(slash + 1).trim() };
}

/** A helper's own record belongs to the chat that started it. */
function mayGoOn(history: SessionEventHistory, id: string): boolean {
  try { assertSessionContinuationControls(history, id); return true; } catch { return false; }
}

/** The record to go on with: the one that was named (its first letters are enough), or the newest of this agent. */
export function earlierRecord(workspace: string, agentId: string, named: string | undefined): EarlierRecord {
  const history = loadSessionEventHistory({ workspace });
  const asked = summarizeNativeSessions(workspace, agentId, history).filter(one => one.source === "native" && one.turns > 0);
  const fits = named === undefined ? asked.filter(one => one.agentId === agentId && mayGoOn(history, one.sessionId) && !isPrivateChat(workspace, one.sessionId)).slice(0, 1)
    : asked.filter(one => one.sessionId === named || (named.length >= 4 && one.sessionId.startsWith(named)));
  if (fits.length !== 1) throw new AskRefusal(named === undefined ? NOTHING_EARLIER : NO_RECORD(oneLineText(named, 60)));
  const id = fits[0]!.sessionId;
  if (isPrivateChat(workspace, id)) throw new AskRefusal(PRIVATE_COPY);
  const header = history.events.filter(row => row.session_id === id && row.event_type === "request/header").at(-1);
  const meta = header === undefined ? null : parseRequestHeaderMeta(header.meta_json);
  return { id, ai: meta === null ? null : { provider: meta.providerId, model: meta.providerId === "stub" ? null : meta.model } };
}

export interface AiChoice {
  readonly workspace: string; readonly agentId: string;
  readonly provider?: string; readonly model?: string; readonly baseUrl?: string; readonly credential?: string;
}

/** Refuses before anything leaves this computer when a proxy is named that AMC cannot use. */
export function assertWayOut(folder: string, { provider }: AskAi): void {
  const around = studioProxyProblem(folder, process.env, provider);
  if (around !== null) throw new AskRefusal(around);
  try { assertMonth(folder, terminalPerson(folder), provider); } catch (error) { throw new AskRefusal((error as Error).message); }
}

/** Asks a person for what is missing; without a person every question is answered with nothing, so nobody is waited for. */
export async function findAi(choice: AiChoice, deps: ChatSetupDeps, shown = ASK_WITH): Promise<AskAi> {
  const found = await resolveChatSetup(choice, deps);
  if (found === null) throw new AskRefusal(choice.provider === undefined ? NO_AI(shown) : NO_MODEL(choice.provider, shown));
  const { provider, guide } = found;
  if (guide.code === "PROVIDER_UNSUPPORTED") throw new AskRefusal(provider === "" ? NO_AI(shown) : UNKNOWN_AI(oneLineText(provider, 60), NATIVE_FIRST_USE_PROVIDERS));
  if (guide.status === "needs-model") throw new AskRefusal(NO_MODEL(provider, shown));
  if (guide.status === "needs-credential") throw new AskRefusal(NO_KEY(aiName(provider), guide.credential?.ref ?? nativeRouteDefaults(provider)?.defaultCredentialRef ?? "NAME"));
  if (guide.status !== "ready") throw new AskRefusal(guide.message);
  return { provider, model: provider === "stub" ? null : found.model ?? null };
}
