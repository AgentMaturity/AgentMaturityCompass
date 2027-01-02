/**
 * The chats of one person at a terminal: the ones that this person began in the browser, and the ones of the terminal.
 * `amc sessions list`, `amc session open` and the commands beside it use these rows, and so does the chat of the terminal.
 *
 * The record of a terminal chat does not say who wrote it. In a folder with several accounts only an owner sees them, and
 * on the page nobody does.
 */
import { join } from "node:path";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { firstPerson } from "../auth/firstPerson.js";
import type { UserRecord } from "../auth/userSchema.js";
import { getMode } from "../mode/mode.js";
import { sessionWaits } from "../studio/handedOver.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { chatMarks, markChats, type ChatMark } from "../studio/nativeTaskLocalData.js";
import { firstWordsIn, type FirstWords, nameOf, nativeTaskNames, noWordsLeft, REMOVED, UNREADABLE, WORDS_DELETED, WORDS_REMOVED } from "../studio/nativeTaskNames.js";
import { isPrivate } from "../studio/nativeTaskPrivate.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import type { EvidenceEvent } from "../types.js";
import { pathExists } from "../utils/fs.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { agentMarker } from "../vault/operatorContext.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { browserPerson, terminalPerson } from "../you/aboutYouPerson.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { attachesNote } from "./handoffNote.js";
import { summarizeNativeSessions, type LatestSessionResult, type NativeSessionSummary } from "./latestSession.js";
import { parseRequestHeaderMeta } from "./requestHeaderMeta.js";
import { loadListableSessionHistory, type SessionEventHistory } from "./sessionEventHistory.js";
import { SessionHistoryRefused } from "./sessionHistoryReader.js";

export interface ChatRow {
  /** The chat's number for its marks: of a browser chat the task, of a terminal chat the session. */
  readonly number: string;
  /** Its signed record. A chat of the browser has none before its first message arrived. */
  readonly sessionId: string | null;
  readonly name: string;
  readonly begun: "browser" | "terminal";
  readonly ai: { readonly provider: string; readonly model: string | null } | null;
  /** When something last happened in it. */
  readonly at: number;
  readonly messages: number;
  /** `busy`: another window has it open, or an answer is being written in the browser. `stopped`: an answer in it did not end. */
  readonly state: "open" | "busy" | "stopped" | "closed";
  readonly away: boolean;
  /** Its last answer put a plan or a question in front of the person. */
  readonly waits?: "plan" | "question" | undefined;
  /** The project that the person gave it. */
  readonly project?: string;
  /** Its words go when the person ends it. */
  readonly private?: true;
}
export interface ChatList {
  /** Newest first, the put-away ones among them. */
  readonly rows: readonly ChatRow[];
  readonly agentId: string;
  /** Whose marks these are, or null when the list of accounts does not say. */
  readonly person: string | null;
  /** What the person should know about chats that are not here. */
  readonly notes: readonly string[];
  readonly history: SessionEventHistory;
  readonly unreadable: ReturnType<typeof loadListableSessionHistory>["unreadable"];
}

type Stored = Pick<SessionEventHistory, "events" | "sessions">;

/**
 * The record does not check out, so there is no list. `events` and `rows` come from a record that nobody may rely on: they serve
 * only to say in which chat the fault stands (recordFaults.ts).
 */
export class NoChatList extends SessionHistoryRefused {
  constructor(refusal: SessionHistoryRefused, readonly findings: readonly string[], readonly events: SessionEventHistory["events"], readonly rows: readonly ChatRow[]) {
    super(refusal.code, "");
    this.message = refusal.message;
  }
}

/** `signedIn`: the person who is signed in to the page. Without it, the one at this terminal. */
export interface ChatRowOptions { readonly amcHome?: string; readonly signedIn?: string }

const OTHER_ACCOUNT = "The chats of the browser belong to another account. Your account in AMC needs the same name as your account on this computer. To go on with them in the browser, type: amc up";
const OWNER_ONLY = "The record of a terminal chat does not say who wrote it. With several accounts only an owner sees them.";
const SEVERAL = "The record of a terminal chat does not say who wrote it. With several accounts these chats stand only in the terminal.";
const NO_ACCOUNTS = "AMC cannot check the accounts of this folder, so it does not show whose chats these are. Type: amc doctor";
const NO_BROWSER = "AMC cannot check the records of the chats from the browser, so it does not show whose they are.";

export const LOCKED = "The words of these chats are locked. Type the command in a terminal, where AMC asks for the passphrase, or set AMC_VAULT_PASSPHRASE_FILE.";
export const LOCKED_CHAT = LOCKED.replace("these chats", "this chat");

/** Names and words of chats are for a person, not for an AI that runs commands here. */
export function assertChatPerson(workspace: string, why = "Only a person can open this list."): void {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new NativeTaskServiceError("CHAT_PRIVATE", 403, why);
}

/** Who sits at this terminal: the account named as the computer account, or the only account when it has no name yet. On the page it is who signed in. */
function personHere(workspace: string, signedIn?: string): { readonly person: string | null; readonly named: boolean; readonly seesTerminal: boolean; readonly alone: boolean; readonly note?: string } {
  let users: readonly UserRecord[];
  try { users = pathExists(usersConfigPath(workspace)) ? listVerifiedUsers(workspace).users : []; }
  catch { return { person: null, named: false, seesTerminal: false, alone: false, note: NO_ACCOUNTS }; }
  const here = terminalPerson(workspace) ?? THIS_COMPUTER;
  // An account that was switched off keeps its place in the list, and what its person wrote stays in the record. So the page counts it too.
  const alone = users.filter(user => signedIn !== undefined || user.status === "ACTIVE").length < 2;
  if (signedIn !== undefined) return { person: signedIn, named: true, seesTerminal: alone, alone };
  const account = here === THIS_COMPUTER ? firstPerson(users) : users.find(user => user.userId === here);
  return { person: account?.userId ?? THIS_COMPUTER, named: account !== undefined || users.length === 0, alone,
    seesTerminal: alone || account?.roles.includes("OWNER") === true };
}

/** Whether this signed-in person may see the chats of the terminal. Their record does not say who wrote them, so only somebody alone here may. */
export const seesTerminalChats = (workspace: string, signedIn: string): boolean => personHere(workspace, signedIn).seesTerminal;

/**
 * The name that a chat of the terminal has for this signed-in person. While no account has the name of the computer account, the
 * terminal keeps the names under this computer. Somebody alone here gave those too.
 */
export function terminalName(workspace: string, signedIn: string, options: ChatRowOptions = {}): (sessionId: string) => string | undefined {
  const own = chatMarks(signedIn, options).marks, here = personHere(workspace, signedIn).alone ? chatMarks(THIS_COMPUTER, options).marks : {};
  return sessionId => own[sessionId]?.name ?? here[sessionId]?.name;
}
/** What to say behind a new name that the page does not show, or "". */
export const nameStays = (workspace: string, row: ChatRow): string => row.begun === "browser" || personHere(workspace, THIS_COMPUTER).alone ? ""
  : "With several accounts in this folder, a chat of the terminal and its name stand only in the terminal.";

/** The helpers of other chats: a chat's record names each one that it started. */
function helpers(history: Stored): ReadonlySet<string> {
  return new Set(history.events.flatMap(row => {
    if (!row.meta_json.includes('"childSessionId"')) return [];
    const { childSessionId } = JSON.parse(row.meta_json) as { childSessionId?: unknown };
    return typeof childSessionId === "string" && childSessionId !== row.session_id ? [childSessionId] : [];
  }));
}

/**
 * The goals of the terminal, each with the record of its first round, where the words of the person stand. In a goal that round
 * starts before any turn. A helper that an AI sends out stands inside a turn, so its words never name a goal.
 */
function goals(history: Stored): ReadonlyMap<string, string> {
  const turned = new Set<string>(), first = new Map<string, string>();
  for (const row of history.events) {
    if (row.event_type === "turn/start") turned.add(row.session_id);
    if (row.event_type !== "agent_delegation_started" || turned.has(row.session_id) || first.has(row.session_id)) continue;
    const { childRunAs, childSessionId } = JSON.parse(row.meta_json) as { childRunAs?: unknown; childSessionId?: unknown };
    if (childRunAs === "goal-round" && typeof childSessionId === "string") first.set(row.session_id, childSessionId);
  }
  return first;
}

/** The chats whose words were deleted. Their record stays, and they stand in no list. */
function deletedChats(history: Stored): ReadonlySet<unknown> {
  return new Set(history.events.flatMap(row => {
    if (!row.meta_json.includes(WORDS_DELETED)) return [];
    const { auditType, subjectId } = JSON.parse(row.meta_json) as { auditType?: unknown; subjectId?: unknown };
    return row.event_type === "audit" && auditType === WORDS_DELETED ? [subjectId] : [];
  }));
}

/** The chats of the terminal that go on in a chat of the browser, one that is not closed for good. */
function goneOn(history: Stored, browser: readonly NativeTaskDescriptor[] | null): ReadonlySet<unknown> {
  const goOn = new Set(browser?.flatMap(chat => chat.wordsDeletedAt === undefined && (!chat.closed || chat.continuedBy !== undefined) ? [chat.sessionId] : []));
  return new Set(history.events.flatMap(row => row.event_type === "session/open" && goOn.has(row.session_id)
    ? [(JSON.parse(row.meta_json) as { parentSession?: { sessionId?: unknown } }).parentSession?.sessionId] : []));
}

/** The copies that begin where a chat was closed for good. `amc ask --continue` goes on in one, so it is no side question. */
function goOnAfterTheEnd(history: Stored): ReadonlySet<string> {
  const ends = new Set<unknown>(history.events.flatMap(row => row.event_type === "session/close" ? [row.event_hash] : []));
  return new Set(history.events.flatMap(row => row.event_type === "session/open"
    && ends.has((JSON.parse(row.meta_json) as { parentSession?: { finalEventHash?: unknown } }).parentSession?.finalEventHash) ? [row.session_id] : []));
}

/** A question beside a chat (/btw), or a short form of one: a closed copy with one answer. */
export const besideAnother = ({ state, parentSessionId, turns }: NativeSessionSummary): boolean => state === "sealed" && parentSessionId !== null && turns === 1;

const stateOf = (session: NativeSessionSummary): ChatRow["state"] =>
  session.state === "sealed" ? "closed" : session.state === "active" ? "busy" : session.state === "interrupted" ? "stopped" : "open";

export function listChats(workspace: string, agentId: string, options: ChatRowOptions = {}): ChatList {
  if (options.signedIn === undefined && !pathExists(join(workspace, ".amc"))) refuse("NOT_SET_UP", "AMC is not set up in this folder. Go to your workspace, or start here with: amc");
  if (options.signedIn === undefined) assertChatPerson(workspace);
  const heard: { findings?: readonly string[]; stored?: Stored } = {};
  try {
    const { history, unreadable } = loadListableSessionHistory(workspace, (findings, stored) => { Object.assign(heard, { findings, stored }); });
    return { ...chatsIn(workspace, agentId, history, options), history, unreadable };
  } catch (error) {
    // Somebody else wrote while AMC read: that is no fault.
    if (!(error instanceof SessionHistoryRefused) || !["TAMPERED", "UNREADABLE"].includes(error.code)) throw error;
    // Neither is a record that cannot be read while its keys are closed.
    if (error.code === "UNREADABLE" && vaultExists(workspace) && !vaultStatus(workspace).unlocked) throw new Error(LOCKED);
    const { findings = [], stored } = heard; // nothing when AMC could not even read an entry, or the file
    let rows: readonly ChatRow[] = [];
    try { if (stored !== undefined) ({ rows } = chatsIn(workspace, agentId, stored, options)); } catch { /* then no chat can be named */ }
    throw new NoChatList(error, findings, stored?.events ?? [], rows);
  }
}

function chatsIn(workspace: string, agentId: string, history: Stored, options: ChatRowOptions): Omit<ChatList, "history" | "unreadable"> {
  const here = personHere(workspace, options.signedIn), notes = here.note ? [here.note] : [];
  const sorted = here.person === null ? null : chatMarks(here.person, options), marks: Readonly<Record<string, ChatMark | undefined>> = sorted?.marks ?? {};
  if (sorted?.problem) notes.push(sorted.problem);
  const given = options.signedIn === undefined ? (id: string): string | undefined => marks[id]?.name : terminalName(workspace, options.signedIn, options);
  const put = (number: string, messages: number): boolean => messages <= (marks[number]?.away ?? -1);

  const project = (number: string): Pick<ChatRow, "project"> => marks[number]?.project === undefined ? {} : { project: marks[number].project };

  const descriptors = new NativeTaskDescriptors(workspace);
  let kept: NativeTaskDescriptor[] | null = null;
  try { kept = [...descriptors.scan()]; } catch { notes.push(NO_BROWSER); }
  const ofBrowser = new Set(kept?.map(chat => chat.sessionId)), help = helpers(history), deleted = deletedChats(history), moved = goneOn(history, kept), later = goOnAfterTheEnd(history);
  const sessions = new Map(summarizeNativeSessions(workspace, agentId, history).map(session => [session.sessionId, session]));

  const mine = (kept ?? []).filter(chat => here.person !== null && browserPerson(chat.principalId) === here.person && chat.agentId === agentId
    && chat.continuedBy === undefined && chat.wordsDeletedAt === undefined && !(chat.trial && chat.sessionId === null)).map(descriptor => ({ descriptor }));
  if (!here.named && kept?.some(chat => browserPerson(chat.principalId) !== null)) notes.push(OTHER_ACCOUNT);
  const names = nativeTaskNames(workspace, descriptors);
  names.lookForList(mine);
  const browser = mine.map(chat => {
    const { taskId, sessionId, provider, model, revision, updatedAt, closed, pendingTurn } = chat.descriptor, session = sessions.get(sessionId ?? "");
    return { number: taskId, sessionId, name: names.title(chat), begun: "browser", ai: { provider, model }, at: Math.max(updatedAt, session?.updatedAt ?? 0),
      // The page keeps the record open for a while after an answer. Only an answer that is being written stands in the way.
      messages: revision, state: closed ? "closed" : session && (pendingTurn || session.state !== "active") ? stateOf(session) : "open", waits: closed ? undefined : chat.descriptor.handed, away: put(taskId, revision), ...project(taskId), ...(isPrivate(chat.descriptor) && { private: true as const }) } satisfies ChatRow;
  });

  // Without the records of the browser chats AMC cannot leave them out here, and one of them can be somebody else's.
  const terminal = [...sessions.values()].filter(session => session.source === "native" && session.agentId === agentId
    && !ofBrowser.has(session.sessionId) && !help.has(session.sessionId) && !deleted.has(session.sessionId) && !moved.has(session.sessionId)
    && (later.has(session.sessionId) || !besideAnother(session) || given(session.sessionId) !== undefined));
  const shown = here.seesTerminal && (kept !== null || here.alone) ? terminal : [];
  if (terminal.length > 0 && !here.seesTerminal && here.note === undefined) notes.push(options.signedIn === undefined ? OWNER_ONLY : SEVERAL);
  const goal = goals(history), rows = new Map<string, EvidenceEvent[]>([...shown.map(session => session.sessionId), ...goal.values()].map(id => [id, []]));
  for (const row of history.events) rows.get(row.session_id)?.push(row);
  const from = new Map(shown.map(session => [session.sessionId, session.parentSessionId]));
  /** The chats whose short forms this one goes on from, the last one first. It keeps their name. */
  const before = (id: string, seen: readonly string[] = [id]): readonly string[] => {
    const parent = rows.get(id)!.some(attachesNote) ? from.get(id) ?? null : null;
    return parent === null || !from.has(parent) || seen.includes(parent) ? [] : [parent, ...before(parent, [...seen, parent])];
  };
  const firstOf = (id: string): FirstWords => firstWordsIn(workspace, rows.get(id)!.filter(row => row.event_type === "user/message"));
  const all: ChatRow[] = [...browser, ...shown.map(session => {
    const own = rows.get(session.sessionId)!, header = own.filter(row => row.event_type === "request/header").at(-1);
    const round = goal.get(session.sessionId), asked = header && parseRequestHeaderMeta(header.meta_json);
    const earlier = round === undefined ? before(session.sessionId) : [], words = [...earlier].reverse().map(firstOf).find(({ eventId }) => eventId !== null) ?? firstOf(round ?? session.sessionId);
    const noQuestion = round === undefined && session.state !== "active" && words.eventId === null && !own.some(row => row.event_type === "user/message");
    const named = noQuestion ? "A question that did not start" : round === undefined || words.eventId === null ? words.title : `Goal: ${words.title}`;
    return { number: session.sessionId, sessionId: session.sessionId, name: noWordsLeft(words) ? words.title : [session.sessionId, ...earlier].map(given).find(name => name !== undefined) ?? named, begun: "terminal",
      ai: asked ? { provider: asked.providerId, model: asked.model } : null, at: session.updatedAt, messages: session.turns, state: stateOf(session),
      waits: session.state === "sealed" ? undefined : sessionWaits(workspace, own), away: put(session.sessionId, session.turns), ...project(session.sessionId) } satisfies ChatRow;
  })].sort((a, b) => b.at - a.at || a.number.localeCompare(b.number));
  if (all.some(row => row.name === UNREADABLE) && vaultExists(workspace) && !vaultStatus(workspace).unlocked) notes.push(LOCKED);
  return { agentId, person: here.person, notes, rows: all };
}

/**
 * What to say about the newest chat, for `amc chat --continue` and `amc session latest`. `newer`: a newer one of this person in the
 * browser, with a command that opens it, or why the terminal shows none of them. Never a chat of somebody else. `reason`: why no chat goes on.
 */
export function newestWords(workspace: string, agentId: string, latest: LatestSessionResult): { readonly newer: string | null; readonly reason: string | null } {
  const reason = latest.ok ? null : latest.reason, begun = "The newest chat was begun in the browser.";
  if (latest.newerInBrowser === undefined) return { newer: null, reason };
  let list: ChatList;
  try { list = listChats(workspace, agentId); } catch { return { newer: `${begun} To see your chats, type: amc sessions list`, reason }; }
  const row = list.rows.find(one => one.begun === "browser" && one.sessionId !== null && (!latest.ok || one.at > latest.session.updatedAt)), why = list.notes.find(note => note === OTHER_ACCOUNT || note === NO_ACCOUNTS);
  return {
    newer: row?.private ? "Your newest chat is a private one in the browser. To go on with it there, type: amc up"
      : row ? `Your newest chat was begun in the browser. To go on with a copy of it here, type: amc session open ${row.sessionId}` : why === undefined ? null : `${begun} ${why}`,
    reason: latest.ok || list.rows.length > 0 ? reason : "No chat here can go on in this terminal. To begin one, type: amc chat"
  };
}

const LETTERS = 4;
/** The first letters of each number, as many as tell the chats apart. */
export function shortNumbers(rows: readonly ChatRow[]): ReadonlyMap<string, string> {
  const sorted = rows.map(row => row.number).sort();
  const same = (a: string, b = ""): number => { let at = 0; while (at < a.length && a[at] === b[at]) at += 1; return at; };
  return new Map(sorted.map((number, at) => [number, number.slice(0, Math.max(LETTERS, same(number, sorted[at - 1]) + 1, same(number, sorted[at + 1]) + 1))]));
}

/** How a sentence names a chat of the list: its name, and the letters in front of it. Null for every other one. */
export function chatNames(rows: readonly ChatRow[]): (sessionId: string) => string | null {
  const numbers = shortNumbers(rows);
  return sessionId => {
    const row = rows.find(one => one.sessionId === sessionId);
    return row === undefined ? null : `“${oneLineText(row.name, 80)}” (${numbers.get(row.number)})`;
  };
}

const plain = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
/** The chats whose name holds all of these words. */
export const chatsNamed = (rows: readonly ChatRow[], words: string): readonly ChatRow[] => {
  const wanted = plain(words).split(" ");
  return rows.filter(row => { const name = plain(row.name); return wanted.every(word => name.includes(word)); });
};

const refuse = (code: string, message: string): never => { throw new NativeTaskServiceError(code, 404, message); };
/** One chat by its number, the first letters of its number, or its name. */
export function chatBy(rows: readonly ChatRow[], text: string): ChatRow {
  const typed = text.trim(), exact = rows.filter(row => row.number === typed || row.sessionId === typed || plain(row.name) === plain(typed));
  if (exact.length === 1) return exact[0]!;
  const begin = /^[a-zA-Z0-9_-]{2,}$/.test(typed) ? rows.filter(row => row.number.startsWith(typed.toLowerCase()) || row.number.startsWith(typed)) : [];
  if (begin.length === 1) return begin[0]!;
  if (begin.length > 1) refuse("CHAT_AMBIGUOUS", `${begin.length === 2 ? "Two" : String(begin.length)} chats begin with ${typed}. Type more letters.`);
  const named = typed ? chatsNamed(rows, typed) : [];
  if (named.length > 1) refuse("CHAT_AMBIGUOUS", `${named.length === 2 ? "Two" : String(named.length)} chats have this name or these words. Type the letters of one: ${named.slice(0, 5).map(row => shortNumbers(rows).get(row.number)).join(", ")}`);
  return named[0] ?? refuse("CHAT_NOT_FOUND", "No chat begins with these letters or has this name. To see your chats, type: amc sessions list");
}

/**
 * Gives a chat a name, or brings back its first words with an empty one, and returns the name that it has now. The name of
 * a browser chat is sealed in its own record, so the vault has to be open. The name of a terminal chat is a mark of its person.
 */
export function renameChat(workspace: string, list: Pick<ChatList, "person" | "agentId">, row: ChatRow, title: string, options: ChatRowOptions = {}): string {
  assertChatPerson(workspace);
  const name = nameOf({ title });
  if (row.begun === "browser") {
    const descriptors = new NativeTaskDescriptors(workspace), names = nativeTaskNames(workspace, descriptors), descriptor = descriptors.read(row.number);
    if (descriptor === null || browserPerson(descriptor.principalId) !== list.person) return refuse("CHAT_NOT_FOUND", "This chat was not found.");
    const chat = { descriptor };
    names.give(chat, { title });
    names.look([chat]);
    return names.title(chat);
  }
  if (list.person === null) throw new NativeTaskServiceError("NAME_NOT_SAVED", 409, NO_ACCOUNTS);
  if (name && row.name === REMOVED) throw new NativeTaskServiceError("WORDS_REMOVED", 409, WORDS_REMOVED);
  markChats(list.person, { [row.number]: { name: name || null } }, { ...options, workspace });
  return name || (listChats(workspace, list.agentId, options).rows.find(({ number }) => number === row.number)?.name ?? "");
}
