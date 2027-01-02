/**
 * Which of a person's lines an ordinary chat gives to its AI, read again for every message, and whether a chat that was
 * given lines may still send its history. A chat without lines sends exactly what it sent before this part existed.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { hasTable } from "../ledger/ledgerSchema.js";
import { openLedger } from "../ledger/ledger.js";
import { LIVE_FRAME_ENV } from "../llm/adapter/liveTextPreview.js";
import type { LlmRouteConfig } from "../llm/adapter/adapterRegistry.js";
import { agentContextPluginPath } from "../prompt/agentContextPluginFile.js";
import { aboutYouContextPlugin, isMarkedFor, linesNamedIn, type GivenLine, type PartsRow } from "../prompt/context/aboutYouContext.js";
import type { ContextPlugin } from "../prompt/context/contextTypes.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import type { EvidenceEvent } from "../types.js";
import { mayGetLines } from "./aboutYouCompanies.js";
import { aboutYouAllowed, markedAs, pagePerson, terminalPerson } from "./aboutYouPerson.js";
import { wordsForAi } from "./alwaysText.js";
import { wayForAi } from "./ownWay.js";
import { NOTHING_KEPT, readAboutYou, type AboutYou } from "./aboutYouStore.js";

interface Chat {
  readonly workspace: string;
  readonly agentId: string;
  readonly sessionId: string;
  /** Every AI that can get this chat's words, the ones that stand in for the first among them. */
  readonly ais: readonly Pick<LlmRouteConfig, "providerId" | "baseUrl">[];
  readonly amcHome?: string;
}

/** What a person's lines do to one chat. */
export interface AboutYouInChat {
  /** The part that goes along with each message. None when AMC does not know the person. */
  readonly part?: ContextPlugin;
  /** True when the chat with these rows sends nothing more: see {@link mustStop}. Asked again before each message. */
  readonly stops: (rows: readonly EvidenceEvent[]) => boolean;
}

/**
 * A chat in the browser: the lines of the signed-in person, or of this computer while they have no account of their own. An outside editor signs nobody in, so it gets no lines and does
 * not go on with a chat that has some.
 */
export function browserAboutYou(chat: Chat & { readonly principal: string | undefined }): AboutYouInChat {
  const person = pagePerson(chat.workspace, chat.principal), part = person === null ? undefined : partFor(person, chat);
  return { ...(part === undefined ? {} : { part }), stops: rows => mustStop(person, chat, rows) };
}

/**
 * A message at the terminal: the parts that go along with it, or null when this chat sends nothing more. Only `amc
 * agent-loop chat`, which marks its process, gets lines. A script that runs `agent-loop run` gets none, but it can go on
 * with a chat that has some.
 */
export function terminalAboutYou(chat: Chat & { readonly goesOn: boolean }): readonly ContextPlugin[] | null {
  const person = terminalPerson(chat.workspace);
  if (chat.goesOn && mustStop(person, chat, readNativeSessionEvents(chat.workspace, chat.sessionId))) return null;
  const part = person === null || process.env[LIVE_FRAME_ENV] !== "1" ? undefined : partFor(person, chat);
  return part === undefined ? [] : [part];
}

/**
 * Set for the program of a chat. `none`: the person wants to be nobody there. `own-way`: the chat chose the way of
 * answering that the person wrote (./ownWay.ts). Any other value counts as `none`.
 */
export const CHAT_ABOUT_YOU_ENV = "AMC_CHAT_ABOUT_YOU";
/** What a chat sets there. A chat without the person has no way of theirs either. */
export const chatAboutYouEnv = (aboutMe: boolean, ownWay: boolean): { readonly [CHAT_ABOUT_YOU_ENV]?: string } =>
  !aboutMe ? { [CHAT_ABOUT_YOU_ENV]: "none" } : ownWay ? { [CHAT_ABOUT_YOU_ENV]: "own-way" } : {};

/** Nothing when the person switched it off for this chat. Then no mark of the person stands in the record of the parts either. */
const partFor = (person: string, chat: Chat): ContextPlugin | undefined => ![undefined, "own-way"].includes(process.env[CHAT_ABOUT_YOU_ENV]) ? undefined
  : aboutYouContextPlugin({ person, sessionId: chat.sessionId, lines: () => linesFor(person, chat) });
const kept = (person: string, { amcHome }: Chat): AboutYou | "damaged" => readAboutYou(person, amcHome === undefined ? {} : { amcHome });

/** Whether the person and the project let every AI of this chat read the lines now. */
const mayRead = ({ hiddenFrom }: AboutYou, { ais, workspace }: Chat): boolean =>
  ais.every(({ providerId, baseUrl }) => mayGetLines(providerId, hiddenFrom, baseUrl)) && aboutYouAllowed(workspace).allowed;

/**
 * The lines a chat was given stand in its history, and the history goes out again with every message, to each AI of the
 * chat. So a chat that was given lines stops when one of its AIs may not read them now, when it goes on for another
 * person, or when AMC cannot tell. A pause and a deleted line stop no chat: they change what AMC adds.
 */
function mustStop(person: string | null, chat: Chat, rows: readonly EvidenceEvent[]): boolean {
  const given = rows.filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json) as PartsRow).filter(row => linesNamedIn(row).length > 0);
  if (given.length === 0) return false;
  if (person === null) return true;
  const marks = markedAs(chat.workspace, person);
  if (!given.every(row => marks.some(mark => isMarkedFor(row, mark, chat.sessionId)))) return true;
  try {
    const value = kept(person, chat);
    // Deleting everything leaves a file. Without one, nothing says which companies the person switched off.
    return value === "damaged" || value === NOTHING_KEPT || !mayRead(value, chat);
  } catch { return true; }
}

function linesFor(person: string, chat: Chat): readonly GivenLine[] {
  try {
    const value = kept(person, chat);
    if (value === "damaged") return [];
    const lines = [...wordsForAi(value), ...(process.env[CHAT_ABOUT_YOU_ENV] === "own-way" ? wayForAi(value) : [])];
    return lines.length > 0 && mayRead(value, chat) && !worksForOthers(chat) ? lines : [];
  } catch {
    // A wish is never worth a failed message: when anything here cannot be read, the AI gets no lines.
    return [];
  }
}

/** An agent built in a project answers other people, so one person's wishes are not its instructions. */
function worksForOthers({ workspace, agentId }: Chat): boolean {
  if (existsSync(agentContextPluginPath(workspace, agentId))) return true;
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return false;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return hasTable(ledger.db, "a4_projects")
      && ledger.db.prepare("SELECT 1 FROM a4_projects WHERE agent_id = ? AND stage <> 'retired'").get(agentId) !== undefined;
  } finally { ledger.close(); }
}
