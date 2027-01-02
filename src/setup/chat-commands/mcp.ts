import { shownServerText } from "../../mcp/mcpAddReview.js";
import { MCP_NOT_RECORDED, signInMcpByName, switchMcpEverywhereByName, switchMcpOffByName, switchMcpOnByName } from "../../mcp/mcpByName.js";
import { checkMcpServer } from "../../mcp/mcpCheck.js";
import { findScopedMcp, listScopedMcpConfigs, McpScopeError, scopedMcpDirs, type ScopedMcpConfig } from "../../mcp/mcpScopes.js";
import { folderMcpNote, type ChatServers } from "../../mcp/mcpForChat.js";
import { mcpWordsInChat } from "../../mcp/mcpNeeds.js";
import { nameQuestion } from "../../mcp/mcpReviewSteps.js";
import { MCP_USE_DAMAGED, mcpInUse, mcpKeptOff, McpUseError } from "../../mcp/mcpUse.js";
import { chatCopyFor, copyEnd } from "../nativeChatCopies.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const RULES = "Allowing tools changes the rules of this folder. Leave the chat, then:";
const NONE = "No tool programs yet. Leave the chat, then add one: amc mcp add notion";
/** The sentences of the terminal commands, with the way that a person has inside a chat. A yes to tools is not given there. */
const inChat = (words: string): string => mcpWordsInChat(words.replaceAll(/: amc mcp review /g, `. ${RULES} amc mcp review `));
const fullName = ({ scope, id }: ScopedMcpConfig): string => `${scope}:${id}`;

/** `name` is what the person has to type for it. */
function state(entry: ScopedMcpConfig, name: string, { servers }: ChatCommandView): string {
  const { here, config: { grants = [] } } = entry, many = grants.filter(({ name: tool }) => !tool.startsWith("resources/")).length, tools = `${many} tool${many === 1 ? "" : "s"}`;
  const off = mcpKeptOff(fullName(entry), servers.home)?.code === "mcp-off-everywhere";
  if (servers.named.includes(entry.id) && !off) return "in this chat, because it was named when the chat began";
  if (here !== "allowed") return `${here === "changed" ? "changed since your yes" : "not allowed in this folder yet"}. Leave the chat, then: amc mcp review ${name}`;
  if (off) return `off in all folders · /mcp on ${name} --everywhere`;
  return servers.now.some(one => one.name === fullName(entry)) ? `in this chat · ${tools}` : `not in this chat · ${tools} · /mcp on ${name}`;
}

function list(chat: ChatCommandView): void {
  const { entries, problems } = listScopedMcpConfigs(chat.workspace, scopedMcpDirs(chat.workspace, chat.servers.home));
  const brought = folderMcpNote(chat.workspace, chat.servers.home);
  if (entries.length + problems.length === 0) { for (const line of brought.length === 0 ? [NONE] : ["No tool program works here yet.", ...brought]) chat.say(line); return; }
  for (const entry of entries) {
    const name = entries.filter(({ id }) => id === entry.id).length > 1 ? fullName(entry) : entry.id;
    chat.log(`${entry.id} · ${entry.scope === "user" ? "only for you" : "for this folder"} · ${state(entry, name, chat)}`);
  }
  for (const { path } of problems) chat.error(`AMC could not read ${shownServerText(path, 4096)}.`);
  if (mcpInUse(chat.workspace, chat.servers.home) === "damaged") chat.error(MCP_USE_DAMAGED);
  for (const line of brought) chat.say(line);
  chat.say("Try one: /mcp test <name>. Switch: /mcp on <name>, /mcp off <name>. Sign in: /mcp login <name>. What the last answer started: /mcp details");
}

/** A chat goes on in a copy when its tool programs change. A copy can hold the steps of most AIs, not of all. */
function canBeCopied({ workspace, provider, tools, copyWaits }: ChatCommandView, sessionId: string): boolean {
  if (copyWaits) return true;
  try { chatCopyFor(workspace, sessionId, { provider, tools }); return true; } catch { return false; }
}

/** The next question brings these. Says what becomes of the chat. */
function goOn(chat: ChatCommandView, id: string, next: ChatServers, unchanged: string): void {
  const { servers, sessionId, say } = chat, list = (all: ChatServers) => all.map(({ name }) => name).join(" "), before = list(servers.now);
  if (servers.named.includes(id)) { say(`${id} was named when this chat began, so it stays in this chat.`); return; }
  if (list(next) === before) { say(unchanged); return; }
  if (sessionId !== null && !canBeCopied(chat, sessionId)) {
    say("This chat keeps its tool programs. To change them, AMC goes on in a copy, and a part of this chat cannot go along: for example sound, a picture without an answer, or a step that only its own AI can read. A new chat has them as they are now: /clear");
    return;
  }
  for (const note of chat.change({ servers: next })) say(inChat(note));
  if (sessionId !== null && list(servers.now) !== before) say(`Your next question goes on in a copy of this chat${copyEnd(chat.workspace, sessionId)}. This one stays as it is. To keep this one instead: /fork cancel`);
}

async function login(chat: ChatCommandView, name: string): Promise<void> {
  const waiting = new AbortController(), over = new AbortController();
  try {
    chat.say(inChat(await signInMcpByName(chat.workspace, name, id => ({
      signal: waiting.signal,
      open: url => {
        chat.say(`Open this address in your browser and sign in to ${id}. AMC waits for up to five minutes.`);
        chat.log(shownServerText(url, 4096));
        void chat.question("Press Enter to stop waiting: ", over.signal).then(() => { waiting.abort(); });
      },
      mayRegister: async host => (await chat.question(nameQuestion(id, host)))?.trim().toLowerCase() === "yes"
    }), chat.servers.home)));
  } finally { over.abort(); }
}

const STEPS: Readonly<Record<string, (chat: ChatCommandView, name: string) => Promise<void> | void>> = {
  on(chat, name) {
    const { workspace, servers: { home, now } } = chat, use = mcpInUse(workspace, home), { id, scope } = findScopedMcp(workspace, name, scopedMcpDirs(workspace, home)), full = `${scope}:${id}`;
    const { sha256 } = switchMcpOnByName(workspace, full, use !== "damaged" && use[full] === "must", home);
    chat.say(`${id} is on in this folder.`);
    goOn(chat, id, [...now.filter(other => other.name !== full), { name: full, sha256 }].sort((one, other) => one.name < other.name ? -1 : 1), "It is in this chat already.");
  },
  off(chat, name) {
    const { workspace, servers: { home, now } } = chat, { id, name: full, saved, recorded } = switchMcpOffByName(workspace, name, home);
    chat.say(`${id} is off in this folder.${saved ? ` Your yes to its tools stays. On again: /mcp on ${name}` : ""}`);
    if (!recorded) chat.error(MCP_NOT_RECORDED);
    goOn(chat, id, now.filter(other => other.name !== full), "It was not in this chat.");
  },
  async test({ workspace, servers: { home }, say }, name) {
    const entry = findScopedMcp(workspace, name, scopedMcpDirs(workspace, home));
    if (entry.here === "allowed") say(`AMC tries ${entry.id}. That can take up to 30 seconds.`);
    say(inChat(`${entry.id} ${(await checkMcpServer(workspace, entry, home)).says}`));
  },
  login
};

/** `/mcp on notes --everywhere`: the way back from off in all folders. What a folder said before counts again. */
function countsAgain({ workspace, servers: { home, now, named }, say }: ChatCommandView, name: string): void {
  const { id } = switchMcpEverywhereByName(workspace, name, false, home);
  say(`${id} is no longer off in all folders. It is on where it was on before.${named.includes(id) || now.some(one => one.name === `user:${id}`) ? "" : ` For this chat: /mcp on ${id}`}`);
}

/** Refuses a name that nobody saved, and shows the ones that there are. */
function known({ workspace, servers: { home, now } }: ChatCommandView, name: string): void {
  // One whose file is gone can still be switched off. A list that AMC cannot read names none.
  const use = mcpInUse(workspace, home), on = use === "damaged" ? [] : Object.keys(use);
  const all = [...listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, home)).entries.map(fullName), ...now.map(({ name: one }) => one), ...on];
  if (all.some(one => one === name || one.endsWith(`:${name}`))) return;
  const ids = [...new Set(all.map(one => one.slice(one.indexOf(":") + 1)))];
  throw new McpScopeError(ids.length === 0 ? NONE : `No tool program has the name ${shownServerText(name, 80)}. There are: ${ids.join(", ")}.`);
}

export const mcp: ChatCommand = {
  name: "mcp",
  group: "tools",
  words: "[step name]",
  description: "See, try and switch your tool programs",
  async run(words, chat) {
    const [step = "", name, ...rest] = words.split(/\s+/), everywhere = step === "on" && rest.join(" ") === "--everywhere";
    if (step === "") { list(chat); return; }
    if (step === "details" && name === undefined) { chat.servers.last().forEach(chat.log); return; }
    const take = everywhere ? countsAgain : Object.hasOwn(STEPS, step) ? STEPS[step] : undefined;
    if (take === undefined || name === undefined || (rest.length > 0 && !everywhere)) {
      chat.error("Type /mcp, or one of these with a name: /mcp on notes, /mcp off notes, /mcp test notes, /mcp login notion. More: /mcp details");
      return;
    }
    try { known(chat, name); await take(chat, name); }
    catch (error) {
      if (!(error instanceof McpScopeError || error instanceof McpUseError)) throw error;
      chat.error(inChat(error.message.replace(/^--mcp /, "")));
    }
  }
};
