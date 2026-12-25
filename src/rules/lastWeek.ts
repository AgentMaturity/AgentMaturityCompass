/**
 * What a change of the signed list would have done to the calls of the last seven days. It compares two lists, not days:
 * a stop, or a daily number that was used up, changes nothing here. The calls come from the signed records. AMC runs none
 * of them again. Only the steps that this owner may see are counted, and the words of a call are shown only to the
 * person whose chat it was.
 */
import { setImmediate } from "node:timers/promises";
import { createOperationalEvidenceVerifier, legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { seesTerminalChats } from "../session/chatRows.js";
import { readEventPayload } from "../session/eventPayload.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { questionFor } from "./commandQuestions.js";
import { ListRefusal } from "./listChange.js";
import { redacted } from "./ruleControls.js";
import { byName, toolName } from "./ruleWords.js";
import { closedByCompany } from "./toolSwitch.js";
import { lineRefuses } from "./tryCall.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;
/** ponytail: the newest 2,000 calls or five seconds. A longer look needs its own work beside the page. */
const MOST_CALLS = 2000, MOST_TIME = 5000, SHOWN = 50, LONGEST = 300, MOST_BYTES = 8 * 1024 * 1024;

/** What the list alone says about a call. A command is refused, asks, or runs without a question in a chat. Any other tool is refused or open. */
type Answer = "never" | "asks" | "free" | "open";
interface WeekCall { readonly at: number; readonly tool: string; readonly text: string; readonly was: Answer; readonly would: Answer }
/** How many calls there were, how many the new list would have refused, and how many would have run without a question. */
export interface WeekCounts { readonly calls: number; readonly refused: number; readonly free: number }
export interface LastWeek extends WeekCounts {
  readonly words: readonly string[];
  /** The calls with another answer, the newest first, only from chats of this owner. */
  readonly shown: readonly WeekCall[];
}

function answer(workspace: string, list: ToolsConfig, name: string, args: Readonly<Record<string, unknown>>): Answer {
  const tool = byName(list).get(name);
  if (tool === undefined || closedByCompany(tool)) return "never";
  // An AI wrote these arguments. A check that cannot read them refuses a real call too.
  try { if (lineRefuses(workspace, tool, args) !== null) return "never"; } catch { return "never"; }
  if (name !== "bash" || tool.context?.kind === "mcp") return "open";
  try { return questionFor(workspace, list, args).is === "free" ? "free" : "asks"; } catch { return "asks"; }
}

/** The arguments of a call, or why AMC cannot read them. */
function argsOf(workspace: string, row: EvidenceEvent): Readonly<Record<string, unknown>> | "deleted" | "broken" {
  const read = readEventPayload(workspace, row, { maxBytes: MOST_BYTES });
  if (read.status === "missing" && "reason" in read && read.reason === "payload-key-unavailable") throw new ListRefusal("NOT_POSSIBLE", "The vault is locked, so AMC cannot read what agents did. Unlock it, then try again.");
  if (read.status !== "ok") return read.status === "pruned" ? "deleted" : "broken";
  try {
    const said: unknown = JSON.parse(read.bytes.toString("utf8") || "{}");
    return typeof said === "object" && said !== null && !Array.isArray(said) ? said as Readonly<Record<string, unknown>> : {};
  } catch { return {}; } // the AI wrote no proper arguments, and such a call never ran
}

function shownText(args: Readonly<Record<string, unknown>>): string {
  const said = [args.command, args.url, args.path, args.query].find((one): one is string => typeof one === "string") ?? "", text = redacted(said.replace(/\s+/g, " ").trim());
  return text.length > LONGEST ? `${text.slice(0, LONGEST)} ...` : text;
}

interface Looked {
  /** One entry for each step, the newest first, without the chats that are left out. The words only from chats of the owner. */
  readonly steps: readonly { readonly was: Answer; readonly would: Answer; readonly shown: WeekCall | null }[];
  readonly deleted: number; readonly broken: number;
  /** The steps of the terminal and of other programs count too. Otherwise only the chats of this owner do. */
  readonly terminal: boolean;
  /** How many steps AMC looked at, when it did not see all of them. */
  readonly only: number | null; readonly late: boolean;
}

async function look(workspace: string, [before, after]: readonly [ToolsConfig, ToolsConfig], ownerId: string): Promise<Looked> {
  const began = Date.now(), mine = new Set<string>(), others = new Set<string>(), terminal = seesTerminalChats(workspace, ownerId);
  try { for (const { sessionId, principalId } of new NativeTaskDescriptors(workspace).scan()) if (sessionId) (principalId === `session:LOCAL_USER:${ownerId}` ? mine : others).add(sessionId); }
  catch { throw new ListRefusal("NOT_POSSIBLE", "AMC cannot check whose chats these are, so it cannot compare. Run amc verify all to see what is wrong."); }
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.db.prepare("SELECT * FROM evidence_events WHERE event_type = 'tool/call' AND ts >= ? AND (session_id IN (SELECT value FROM json_each(?))) = ? ORDER BY rowid DESC LIMIT ?")
      .all(began - WEEK, JSON.stringify([...terminal ? others : mine]), terminal ? 0 : 1, MOST_CALLS + 1) as EvidenceEvent[];
    const keys = legacyLedgerRowKeys(workspace), problemsOf = createOperationalEvidenceVerifier(workspace, { ledger, trust: workspaceSelfTrust(workspace) });
    const broken = new Set<string>(), deleted = new Set<string>(), known = new Map<string, readonly [Answer, Answer]>(), steps: (Looked["steps"][number] & { readonly chat: string })[] = [];
    let looked = 0, late = false;
    for (const row of rows.slice(0, MOST_CALLS)) {
      if (looked % 20 === 0) await setImmediate(); // other people of this server go on meanwhile
      if (Date.now() - began > MOST_TIME) { late = true; break; }
      looked += 1;
      const chat = row.session_id;
      if (broken.has(chat) || deleted.has(chat)) continue;
      const problems = problemsOf([row]);
      verifyRowIntegrity(keys, row, problems, workspace);
      const args = problems.length > 0 ? "broken" : argsOf(workspace, row);
      if (typeof args === "string") { (args === "broken" ? broken : deleted).add(chat); continue; }
      const { toolName: name } = JSON.parse(evidenceWithOpenedMetadata(workspace, row).meta_json) as { toolName?: unknown };
      if (typeof name !== "string") continue;
      const same = JSON.stringify([name, args]), [was, would] = known.get(same) ?? [answer(workspace, before, name, args), answer(workspace, after, name, args)];
      known.set(same, [was, would]);
      steps.push({ chat, was, would, shown: was !== would && mine.has(chat) ? { at: row.ts, tool: toolName(name), text: shownText(args), was, would } : null });
    }
    return { steps: steps.filter(({ chat }) => !broken.has(chat) && !deleted.has(chat)), deleted: deleted.size, broken: broken.size, terminal, late, only: late || rows.length > MOST_CALLS ? looked : null };
  } finally { ledger.close(); }
}

const chats = (count: number, one: string, many: string): string[] => count === 0 ? [] : [count === 1 ? `1 chat ${one}` : `${count} chats ${many}`];
const some = (count: number, words: string): string[] => count === 0 ? [] : [words];

/** `lists` are the list in force and the one that the owner looks at, and `digest` is the fingerprint of the preview. */
export async function lastWeek(workspace: string, lists: readonly [ToolsConfig, ToolsConfig], ownerId: string, digest: string): Promise<LastWeek> {
  const { steps, deleted, broken, terminal, only, late } = await look(workspace, lists, ownerId), changed = steps.filter(({ was, would }) => was !== would), calls = steps.length;
  const count = (test: (was: Answer, would: Answer) => boolean): number => changed.filter(({ was, would }) => test(was, would)).length;
  const refused = count((_was, would) => would === "never"), free = count((_was, would) => would === "free"), asks = count((was, would) => was === "free" && would === "asks");
  const opened = changed.length - refused - free - asks, unsaid = changed.filter(({ shown }) => shown === null).length, where = terminal ? "in chats of AMC" : "in your chats";
  remember(`${ownerId} ${digest}`, { calls, refused, free });
  return { calls, refused, free, shown: changed.flatMap(({ shown }) => shown ?? []).slice(0, SHOWN), words: [
    calls === 0 ? deleted + broken > 0 ? "AMC found no step of an agent that it can count." : `Agents used no tool ${where} in the last 7 days.` : `Agents took ${calls === 1 ? "1 step" : `${calls} steps`} with a tool ${where} in the last 7 days.`,
    ...(calls > 0 && changed.length === 0 ? ["With this change every answer would have been the same."] : []),
    ...some(refused, `${refused} of them would have been refused.`), ...some(free, `${free} of them would have run without a question.`),
    ...some(asks, `AMC would have asked before ${asks} of them.`), ...some(opened, `${opened} of them would not have been refused.`),
    ...some(unsaid, unsaid === 1 ? "1 of these steps is in a terminal or in another program. AMC does not show its words." : `${unsaid} of these steps are in a terminal or in another program. AMC does not show their words.`),
    ...chats(deleted, "has no words any more and is not counted.", "have no words any more and are not counted."),
    ...chats(broken, "does not check out and is not counted. Run amc verify all to see what is wrong.", "do not check out and are not counted. Run amc verify all to see what is wrong."),
    ...(only === null ? [] : [`${late ? "AMC stopped after 5 seconds. " : ""}It looked at the newest ${only} steps only.`.replace(/^It/, "AMC")]),
    "AMC leaves out steps in chats of other people unless you may read those chats."] };
}

/** The numbers for the signed row. AMC counted them itself, so no page can send others. */
const compared = new Map<string, WeekCounts>(), KEPT = 50;
function remember(key: string, counts: WeekCounts): void {
  compared.set(key, counts);
  if (compared.size > KEPT) compared.delete(compared.keys().next().value!);
}
/** What this owner read about exactly this change, or undefined when nobody compared. */
export const weekOf = (ownerId: string, digest: string): WeekCounts | undefined => compared.get(`${ownerId} ${digest}`);
