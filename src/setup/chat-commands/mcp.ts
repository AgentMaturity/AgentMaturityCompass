import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { shownServerText } from "../../mcp/mcpAddReview.js";
import { MCP_NOT_RECORDED, signInMcpByName, switchMcpOffByName, switchMcpOnByName } from "../../mcp/mcpByName.js";
import { checkMcpServer } from "../../mcp/mcpCheck.js";
import { findScopedMcp, listScopedMcpConfigs, McpScopeError, scopedMcpDirs, type ScopedMcpConfig } from "../../mcp/mcpScopes.js";
import type { ChatServers } from "../../mcp/mcpForChat.js";
import { MCP_USE_UNREADABLE, mcpInUse, McpUseError } from "../../mcp/mcpUse.js";
import { prepareForkConversation, selectForkPrefix } from "../../session/forkConversation.js";
import { loadSessionEventHistory } from "../../session/sessionEventHistory.js";
import { SessionHistoryRefused } from "../../session/sessionHistoryReader.js";
import { extractEnvelope } from "../../session/sessionTypes.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const RULES = "Allowing tools changes the rules of this folder. Leave the chat, then:";
const NONE = "No tool programs yet. Leave the chat, then add one: amc mcp add notion";
/** The sentences of the terminal commands, with the way that a person has inside a chat. */
const inChat = (words: string): string => words.replaceAll(/: amc mcp review /g, `. ${RULES} amc mcp review `).replaceAll(/\bamc mcp (on|off|test|login) /g, "/mcp $1 ");
const fullName = ({ scope, id }: ScopedMcpConfig): string => `${scope}:${id}`;

/** `name` is what the person has to type for it. */
function state(entry: ScopedMcpConfig, name: string, { servers }: ChatCommandView): string {
  const { here, config: { grants = [] } } = entry, many = grants.filter(({ name: tool }) => !tool.startsWith("resources/")).length, tools = `${many} tool${many === 1 ? "" : "s"}`;
  if (servers.named.includes(entry.id)) return "in this chat, because it was named when the chat began";
  if (here !== "allowed") return `${here === "changed" ? "changed since your yes" : "not allowed in this folder yet"}. Leave the chat, then: amc mcp review ${name}`;
  return servers.now.some(one => one.name === fullName(entry)) ? `in this chat · ${tools}` : `not in this chat · ${tools} · /mcp on ${name}`;
}

function list(chat: ChatCommandView): void {
  const { entries, problems } = listScopedMcpConfigs(chat.workspace, scopedMcpDirs(chat.workspace, chat.servers.home));
  if (entries.length + problems.length === 0) { chat.say(NONE); return; }
  for (const entry of entries) {
    const name = entries.filter(({ id }) => id === entry.id).length > 1 ? fullName(entry) : entry.id;
    chat.log(`${entry.id} · ${entry.scope === "user" ? "only for you" : "for this folder"} · ${state(entry, name, chat)}`);
  }
  for (const { path } of problems) chat.error(`AMC could not read ${shownServerText(path, 4096)}.`);
  if (mcpInUse(chat.workspace, chat.servers.home) === "damaged") chat.error(MCP_USE_UNREADABLE);
  chat.say("Try one: /mcp test <name>. Switch: /mcp on <name>, /mcp off <name>. Sign in: /mcp login <name>. What the last answer started: /mcp details");
}

/** A chat goes on in a copy when its tool programs change. A copy can hold the steps of most AIs, not of all. */
function canBeCopied(workspace: string, sessionId: string): boolean {
  try {
    const rows = loadSessionEventHistory({ workspace, sessionId }).events.map(row => evidenceWithOpenedMetadata(workspace, row)).filter(row => extractEnvelope(row.meta_json) !== null);
    prepareForkConversation(workspace, selectForkPrefix(rows).rows);
    return true;
  } catch (error) { return !(error instanceof SessionHistoryRefused && error.code === "UNSUPPORTED_FORMAT"); } // What is wrong with the record itself, the copy says.
}

/** The next question brings these. Says what becomes of the chat. */
function goOn(chat: ChatCommandView, id: string, next: ChatServers, unchanged: string): void {
  const { servers, sessionId, say } = chat, list = (all: ChatServers) => all.map(({ name }) => name).join(" "), before = list(servers.now);
  if (servers.named.includes(id)) { say(`${id} was named when this chat began, so it stays in this chat.`); return; }
  if (list(next) === before) { say(unchanged); return; }
  if (sessionId !== null && !canBeCopied(chat.workspace, sessionId)) {
    say("This chat keeps its tool programs. To change them, AMC goes on in a copy, and it cannot copy a chat with a long result or with steps that only its own AI can read. A new chat has them as they are now: /clear");
    return;
  }
  for (const note of servers.use(next)) say(inChat(note));
  if (sessionId !== null && list(servers.now) !== before) say("Your next question goes on in a copy of this chat. This one stays as it is. To keep this one instead: /fork cancel");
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
      mayRegister: async () => (await chat.question(`${id} wants to know which program asks. AMC sends its name and this computer's return address, and nothing about you. Type yes to allow it: `))?.trim().toLowerCase() === "yes"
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

/** Refuses a name that nobody saved, and shows the ones that there are. */
function known({ workspace, servers: { home, now } }: ChatCommandView, name: string): void {
  // One whose file is gone can still be switched off.
  const all = [...listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, home)).entries.map(fullName), ...now.map(({ name: one }) => one), ...Object.keys(mcpInUse(workspace, home))];
  if (all.some(one => one === name || one.endsWith(`:${name}`))) return;
  const ids = [...new Set(all.map(one => one.slice(one.indexOf(":") + 1)))];
  throw new McpScopeError(ids.length === 0 ? NONE : `No tool program has the name ${shownServerText(name, 80)}. There are: ${ids.join(", ")}.`);
}

export const mcp: ChatCommand = {
  name: "mcp",
  description: "See, try and switch your tool programs.",
  async run(words, chat) {
    const [step = "", name, ...rest] = words.split(/\s+/);
    if (step === "") { list(chat); return; }
    if (step === "details" && name === undefined) { chat.servers.last().forEach(chat.log); return; }
    const take = Object.hasOwn(STEPS, step) ? STEPS[step] : undefined;
    if (take === undefined || name === undefined || rest.length > 0) {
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
