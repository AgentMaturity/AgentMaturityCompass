/**
 * `amc session check [chat]`: the check of `amc agent-loop verify` for one chat, said in words that a person can act on. Other open chats
 * keep the whole ledger waiting, but do not prevent checking this chat. The fingerprint in the folder never counts as confirmed by itself.
 */
import { join } from "node:path";
import type { Command } from "commander";
import chalk from "chalk";
import { UNANCHORED_ERASURE, otherSessionOpen, soundBesideOpenSessions, targetSessionOpen, verifyAgentRun, waitingSessions, type AgentRunVerification } from "./agent/runReport.js";
import { openVaultForChats } from "./cli-session-list-commands.js";
import { agentRunExitCode, trustFromFlags } from "./cli-trust-flags.js";
import { resolveAgentId } from "./fleet/paths.js";
import { assertChatPerson, chatBy, chatNames, listChats, NoChatList, type ChatRow } from "./session/chatRows.js";
import { VERIFIED_WITH_QUARANTINE } from "./session/sessionOrphanDisposition.js";
import { KEYS_CLOSED_FINDING } from "./ledger/sessionVerification.js";
import { anchorNeedsPerson } from "./session/ledgerHeadAnchor.js";
import { FAULT_STEP, faultWords } from "./session/recordFaults.js";
import type { SessionEventHistory } from "./session/sessionEventHistory.js";
import { captureSessionSealStatus, type SessionSealDowngradeStatus } from "./session/sessionSealVerification.js";
import { monitorPinStatus } from "./trust/monitorPin.js";
import { endOfYes, yesEnded } from "./trust/yesEnded.js";
import { pathExists } from "./utils/fs.js";
import { oneLineText } from "./utils/terminalEscape.js";
import { ownSentence } from "./utils/terminalMarkdown.js";
import { vaultPassphraseFromEnv } from "./vault/passphraseFile.js";
import { unlockVault, vaultExists, vaultOpensWith, vaultStatus } from "./vault/vault.js";

const NO_CHAT = "There is no chat in this folder yet. Begin one with amc chat.";
const REVIEW_CASEBOOK = '"casebookId":"eval-judge:change-review"'; // runJudgeSession with the label of src/review/reviewChange.ts
const NOT_SHOWN = "Such a check does not show whether an answer is right.";

type Report = AgentRunVerification;
type Seals = Pick<SessionSealDowngradeStatus, "sealDowngradeChecked" | "legacySeals">;
type Admission = ReturnType<typeof monitorPinStatus>["admission"];

interface Checked {
  readonly report: Report;
  readonly seals: Seals;
  /** The verdict of the technical check. */
  readonly code: number;
  /** The words of the chats did not open. */
  readonly locked: boolean;
  readonly admission: Admission;
  readonly rows: readonly ChatRow[];
  readonly events: SessionEventHistory["events"];
}

/** `good` only for code 0. `fault`: something in the record is wrong. `open`: the check did not come to its end, or found something to look at. */
interface CheckWords { readonly found: "good" | "open" | "fault"; readonly lines: readonly string[] }

/** The words of an entry did not open, a short form cannot be compared with the words it stands for, or a part of the record has no end yet: AMC knows by its words that it still runs. While the keys are closed none of these is a fault. */
const NOT_OPENED = / payload authentication failed$|^Session \S+ missing seal$| has missing payload; measured savings are unavailable$/;
/** The questions to the AI that the record explains, also when their words were deleted. */
const EXPLAINED: readonly string[] = ["reconstructed", "payload-erased", "payload-pruned"];

/** What is wrong with the record in one sentence, and one next step. Null when nothing is. Words that are locked, or were deleted with a note, are no fault, and neither is another chat that is open. */
function fault({ report, locked, rows, events }: Pick<Checked, "report" | "locked" | "rows" | "events">): readonly [what: string, next: string] | null {
  const waits = waitingSessions(report), unsigned = report.unsignedRowIds.length;
  const findings = [...report.ledgerErrors, ...report.sessionChainErrors.filter(line => !waits.includes(line) && line !== targetSessionOpen(report.sessionId))]
    .filter(line => !locked || (line !== KEYS_CLOSED_FINDING && !NOT_OPENED.test(line)));
  if (findings.length > 0) return faultWords(findings, events, { named: chatNames(rows), own: report.sessionId, end: report.headAnchor?.status });
  if (unsigned > 0) return [`${unsigned} ${unsigned === 1 ? "entry has" : "entries have"} no signature.`, FAULT_STEP];
  return locked || report.requests.every(({ status, detail }) => EXPLAINED.includes(status) || detail === UNANCHORED_ERASURE) ? null
    : ["A question to the AI cannot be read back from the record.", FAULT_STEP];
}

const everyDetail = (id: string): string => `Every detail: amc agent-loop verify ${id}`;
const doNotRely = (chat: string): string => `This record does not check out. Do not rely on ${chat} until you know why.`;
const chatName = (row: ChatRow): string => `the chat “${oneLineText(row.name, 80)}”`;
const chatAsked = (rows: readonly ChatRow[], typed: string | undefined): ChatRow | undefined => typed === undefined ? rows.find(one => one.sessionId !== null) : chatBy(rows, typed);

/** The record does not check out so far that AMC shows no chat. The one that the person asked about still has its name. */
function noListWords({ findings, events, rows }: NoChatList, typed: string | undefined): readonly string[] {
  let row: ChatRow | undefined;
  try { row = chatAsked(rows, typed); } catch { /* the sentence then stands for every chat here */ }
  const own = row?.sessionId ?? undefined;
  return [doNotRely(row === undefined ? "the chats of this folder" : chatName(row)),
    ...faultWords(findings, events, { named: chatNames(rows), own }), ...(own === undefined ? [] : [everyDetail(own)])];
}

/** What ends the wait for other chats. A chat of the terminal waits only while an answer is being written or a question stands in it. */
function endTheWait(others: readonly (ChatRow | undefined)[]): string[] {
  const terminal = others.filter(row => row?.begun === "terminal");
  return [
    ...(terminal.length === 0 ? [] : ["In the window of that chat, answer the question or close the chat with /exit. Then check again."]),
    ...(terminal.length === 1 ? [`Is the window gone? Then go on in the chat once and leave it with /exit: amc chat --session ${terminal[0]!.sessionId}`] : []),
    ...(terminal.length === others.length ? [] : ["A chat on the page stays open while AMC runs. Stop AMC with amc down, then check again."])
  ];
}

/** What the check found. `code` is the verdict of the technical check. A fault comes before everything else, also when something is locked, deleted or set aside. */
function checkWords(chat: string, checked: Checked): CheckWords {
  const { report, seals, code, locked, admission, rows } = checked, id = report.sessionId;
  const more = everyDetail(id);
  // The newest entries can only be missed by a computer that kept where the record ended.
  const end = report.headAnchor?.checked === true && (seals.legacySeals === 0 || seals.sealDowngradeChecked) ? [] : ["AMC cannot tell whether somebody took away the newest entries."];
  const open = (...lines: readonly string[]): CheckWords => ({ found: "open", lines: [...lines, ...end, more] });
  const wrong = fault(checked);
  if (wrong !== null) return { found: "fault", lines: [doNotRely(chat), ...wrong,
    ...(locked ? ["The words of the chats here are locked, so AMC could not look at all of it. Check again in a terminal, where AMC asks for the passphrase."] : []), more] };
  const waiting = waitingSessions(report), waitingChats = (report.unfinalizedSessions ?? []).filter(other => waiting.includes(otherSessionOpen(other))), named = chatNames(rows);
  const names = waitingChats.map(other => `The check of the whole folder still waits for ${named(other) === null ? `chat ${oneLineText(other, 300)}` : `the chat ${named(other)}`}.`);
  // Over words that are locked, a chat that was closed looks open too.
  if (!locked && report.sessionChainErrors.includes(targetSessionOpen(id))) return open(`Not checked to the end: ${chat} is still open or broke off.`);
  if (code === 0) return { found: "good", lines: [end.length === 0 ? `Checked: the record of ${chat} is whole, and it is signed with the key that you confirmed for this folder.`
    : `Checked: AMC found no fault in the record of ${chat}, and it is signed with the key that you confirmed for this folder.`, ...end, ...names, NOT_SHOWN] };
  if (report.unanchoredErasureRecords?.length) return open(`Not checked to the end: a note says that words of ${chat} were deleted, and no confirmed key signed that note. AMC does not know who deleted them.`);
  if (report.restoredAfterErasure?.length) return open(`Look at this first: words of ${chat} are there again, although a signed note says that they were deleted.`);
  if (locked || report.payloadsNotEvaluated?.length) return open("Not checked to the end: the words of the chats here are locked. Type the command in a terminal, where AMC asks for the passphrase, or type amc vault unlock first.");
  if (report.erasedReferences?.length || report.requests.some(({ status }) => status === "payload-pruned")) return open(`Not checked to the end: words of ${chat} were deleted, so AMC cannot check all of it.`);
  const waits = waiting.length, sound = soundBesideOpenSessions(report);
  const aside = report.quarantinedSessions?.length ? ["This folder also has chats whose record broke off, and somebody set them aside."] : [];
  const others = waits === 0 ? [] : [`${waits === 1 ? "Another chat in this folder is" : `${waits} other chats in this folder are`} still open, or broke off, so AMC cannot finish the check of the folder now.`,
    ...names, ...endTheWait(waitingChats.map(other => rows.find(row => row.sessionId === other)))];
  if (sound && !report.trustRoot.anchored) {
    if (admission !== "not-pinned") return open(`Not checked to the end: the parts of the record of ${chat} fit together, but this computer does not accept the key that signed it. Look before you confirm anything: amc trust pin-monitor --status`);
    return { found: "open", lines: [`Half checked: the parts of the record of ${chat} fit together. AMC cannot say yet who signed it, because nobody confirmed the key of this folder.`,
      "Somebody who can write in this folder could have put another record with another key here. To rule that out from now on, confirm the key once: amc trust pin-monitor",
      ...aside, ...others, ...end, NOT_SHOWN] };
  }
  if (report.integrityOk && report.status === VERIFIED_WITH_QUARANTINE) return open("Not checked to the end: this folder has chats whose record broke off, and somebody set them aside. AMC found nothing else.");
  // Sound and signed, and yet something about the rest of the folder stays open: that is no fault of this record.
  if (sound && waits > 0 && !anchorNeedsPerson(report.headAnchor?.status)) return open(`Not checked to the end: AMC found no fault in the record of ${chat}, and it is signed with the key that you confirmed for this folder.`, ...aside, ...others);
  if (sound) return open(`Not checked to the end: AMC found no fault in the record of ${chat}, and it could not finish the check of this folder.`, ...(waits === 0 ? [] : [...aside, ...others]));
  return { found: "fault", lines: [doNotRely(chat), more] };
}

/** `amc review` names its record below the remarks. A review is no chat, so it stands in no list and is found by its number only. */
function reviewBy(history: ReturnType<typeof listChats>["history"], typed: string | undefined): string | undefined {
  if (typed === undefined || !/^[0-9a-f][0-9a-f-]{7,}$/i.test(typed.trim())) return undefined;
  const found = history.events.filter(row => row.event_type === "session/open" && row.session_id.startsWith(typed.trim().toLowerCase()) && row.meta_json.includes(REVIEW_CASEBOOK));
  return found.length === 1 ? found[0]!.session_id : undefined;
}

const COLOURS = { good: chalk.green, open: chalk.yellow, fault: chalk.red } as const;

export function registerSessionCheckCommand(session: Command): void {
  session.command("check [chat]").description("Check the signed record of one of your chats, the newest one when you name none.")
    .option("--agent <id>", "Choose which agent's chats to use.")
    .action(async (typed: string | undefined, { agent }: { agent?: string }) => {
      const workspace = process.cwd();
      try {
        assertChatPerson(workspace, "This check names chats by the words of a person, so only a person can start it. An agent can check the whole record of the folder with: amc session verify");
        if (!pathExists(join(workspace, ".amc"))) throw new Error(NO_CHAT);
        await openVaultForChats(workspace);
        // A chat gives its passphrase to this check in the environment. The checks open the words with it one by one; opened once, the verdict knows it too.
        const given = vaultExists(workspace) && !vaultStatus(workspace).unlocked ? vaultPassphraseFromEnv() : null;
        if (given !== null && vaultOpensWith(workspace, given)) unlockVault(workspace, given);
        const { rows, history } = listChats(workspace, resolveAgentId(workspace, agent)), review = reviewBy(history, typed);
        const row = review !== undefined ? { sessionId: review } : chatAsked(rows, typed);
        if (row === undefined) throw new Error(NO_CHAT);
        const id = row.sessionId, what = "name" in row ? chatName(row) : "the review";
        if (id === null) throw new Error("Nothing was said in this chat yet, so there is nothing to check.");
        const trust = trustFromFlags({}, ["ledger-row"]);
        const { result: report, sealStatus } = await captureSessionSealStatus(workspace, id, () => verifyAgentRun(workspace, id, trust, { allowQuarantinedSessions: true, reportSubjectErasures: true }));
        const seals = sealStatus ?? { legacySeals: 0, sealDowngradeChecked: false };
        const intact = soundBesideOpenSessions(report) && !report.quarantinedSessions?.length;
        const code = agentRunExitCode({ ...report, ...seals, integrityOk: report.integrityOk || intact }, trust);
        let admission: ReturnType<typeof monitorPinStatus>["admission"] = null;
        try { ({ admission } = monitorPinStatus(workspace)); } catch { /* then the key is not one that a person can confirm here */ }
        const locked = vaultExists(workspace) && !vaultStatus(workspace).unlocked;
        const { found, lines: [verdict = "", ...rest] } = checkWords(what, { report, seals, code, locked, admission, rows, events: history.events });
        console.log(COLOURS[found](ownSentence(verdict)));
        for (const line of rest) console.log(ownSentence(line));
        process.exitCode = code;
      } catch (error) {
        const end = endOfYes(error);
        const [verdict = "", ...rest] = error instanceof NoChatList ? noListWords(error, typed)
          : end !== null ? [`Not checked. ${yesEnded(end)}`] : [oneLineText(error instanceof Error ? error.message : String(error), 1024)];
        console.error(chalk.red(ownSentence(verdict)));
        for (const line of rest) console.error(ownSentence(line));
        process.exitCode = 1;
      }
    });
}
