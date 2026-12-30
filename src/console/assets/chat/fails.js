// Everything that can go wrong with a question, in plain words, and for each one thing that helps. The question itself is
// kept: it stands in the chat, and the help sends it again.
import { rulesNotice } from "../look/parts/aiRules.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { companyOf, madeUp, nameOf, onThisComputer } from "./ais.js";
import { stopWords, wayPast } from "./stopAt.js";
import { takingOver } from "./takeOver.js";
import { moment } from "./turns.js";

const WRITING = "Another program is writing to this folder's records.";
const DIFFERENT_RECORD = "The record of this folder is not the one that this computer remembers. It may be an older copy.";
const KEPT = "Your words are kept.";
const recordCheck = () => html`${KEPT} AMC sends nothing to an AI until that is solved. In a terminal, <code>amc session check</code> shows what is wrong and what you can do.`;
const AGAIN = ["Try again", { act: "again" }], CHANGE = ["Change my words", { act: "back" }];
const CHOOSE = ["Choose another AI", { act: "who" }], NEW = ["Ask in a new chat", { act: "ask-new" }], ON = ["Go on in a new chat", { act: "go-on-new" }];
const PLAIN = ["Ask with Only this chat", { act: "ask-plain" }];
const WITHOUT = ["Ask without tool programs", { act: "ask-plain" }];
const HOUSE = ["Open House rules", { to: "./house-rules" }], HOOKS = ["Open Hooks", { to: "./hooks" }];
const NETWORK = ["Set up the company network", { to: "./settings#computer" }];
/** The records of the agent that this chat belongs to. */
const evidence = (words, agent = "default") => [words, { to: `./evidence?agent=${encodeURIComponent(agent)}` }];
/** Another AI that can answer now, when this browser knows one. */
const other = ({ other: ai }) => (ai ? [`Let ${nameOf(ai)} answer`, { act: "ask-other" }] : CHOOSE);

/** kind: ({ ai, agent, other, text, why, returnsAt, pictures, closed, longer }) => [what happened, what is true now and what to do, the one
 *  press that helps] */
const FAILS = {
  busyStart: () => [WRITING, `For this request, AMC sent nothing to an AI. ${KEPT}`, AGAIN],
  busyRecords: ({ agent }) => [WRITING, `${KEPT} Your question may already have gone to the AI. Look on the page Evidence first. Try again when the other program finishes.`, evidence("Open Evidence", agent)],
  aiRules: ({ owner }) => [rulesNotice, KEPT, owner ? HOUSE : CHOOSE],
  amc: () => ["AMC does not answer.", `${KEPT} AMC may have stopped, or it is starting again.`, AGAIN],
  out: () => ["You are signed out.", `${KEPT} Sign in, and send them then.`,
    ["Sign in", { to: `./login?next=${encodeURIComponent(`chat${location.search}`)}` }]],
  signatures: () => ["AMC cannot check the workspace signatures.", `${KEPT} Ask an owner to check the workspace.`, AGAIN],
  origin: ({ text }) => ["AMC could not confirm the address of this page.",
    "Open Chat from the workspace on this computer.", ["Copy my words", { act: "amc-copy", val: text }]],
  reader: ({ text }) => ["You can read chats here, but you cannot write.",
    "An owner of this workspace can give you the role Operator.", ["Copy my words", { act: "amc-copy", val: text }]],
  account: () => ["This needs an account, so that AMC knows who decided.",
    `${KEPT} Make an account, then send them again.`, ["Make an account", { act: "amc-account", val: "Make an account" }]],
  person: (at) => [`${nameOf(at.ai)} answers only you, at this computer.`,
    `${KEPT} An AI with a key also answers from elsewhere.`, other(at)],
  missing: ({ ai }) => [`No key from ${companyOf(ai)} is saved.`, `${KEPT} They go out when the key is there.`,
    ["Put in a key", { act: "ways", val: "key" }]],
  keyProgram: ({ ai }) => [`Your password program gave no key for ${companyOf(ai)}.`, `Nothing was sent. ${KEPT} Unlock the program, then try again, or press Test the key under Connections to see why.`, AGAIN],
  nameless: ({ ai }) => [`AMC does not know which AI of ${companyOf(ai)} should answer.`,
    `${KEPT} They go out when you have chosen one.`, ["Choose one", { act: "who" }]],
  refused: ({ ai }) => [`${companyOf(ai)} refused the key.`, `${KEPT} Somebody may have changed or removed the key.`,
    ["Put in a new key", { act: "ways", val: "key" }]],
  used: (at) => [`Your account with ${companyOf(at.ai)} has nothing left.`, `${KEPT} Another AI can answer them now.`, other(at)],
  plan: (at) => ["Your ChatGPT plan has nothing left right now.", `${KEPT} ${
    at.returnsAt ? `It goes on ${moment(at.returnsAt)}.` : "OpenAI shows the details on its own page."
  } Another AI can answer them now.`, other(at)],
  planless: (at) => ["OpenAI does not let this account use its plan in AMC.", `${KEPT} An AI with a key can answer them.`, other(at)],
  signin: () => ["OpenAI asks you to sign in again.", `${KEPT} They go out when you are signed in.`,
    ["Sign in to ChatGPT", { act: "ways", val: "chatgpt" }]],
  away: ({ ai, other: next, through }) => (next && onThisComputer(next)
    ? [`AMC could not reach ${companyOf(ai)}.`, `${KEPT} ${through ? `AMC asked through the proxy ${through}. ` : ""}You can try another AI.`, other({ other: next })]
    : [`AMC could not reach ${companyOf(ai)}.`, `${KEPT} ${through ? `AMC asks through the proxy ${through}. Check the connection, or ask the people who run the proxy.`
      : "Check the internet connection of this computer."}`, AGAIN]),
  proxy: ({ why }) => ["Nothing was sent.", `${KEPT} ${String(why ?? "").replace(/ Nothing was sent\.$/, "")}`, AGAIN],
  off: ({ ai }) => [`${companyOf(ai)} does not answer.`, `${KEPT} Start ${companyOf(ai)} on this computer, then try again.`, AGAIN],
  fault: ({ ai, returnsAt }) => [`${nameOf(ai)} cannot answer right now.`,
    `${KEPT} ${returnsAt ? `Try again ${moment(returnsAt)}.` : "Try again in a minute."}`, AGAIN],
  programs: ({ why }) => ["A tool program did not come along.", `${KEPT} ${why ?? ""}`, WITHOUT],
  programsChanged: ({ why }) => ["The tool programs of this chat changed.", `${KEPT} ${why ?? ""}`, NEW],
  slow: ({ ai, why }) => [why || `${nameOf(ai)} could not answer the faster way.`, `${KEPT} ${why ? "" : "The AI company may have no room there right now. "}You can ask at the usual speed and price.`,
    ["Ask at the usual speed", { act: "ask-slow" }]],
  cannot: (at) => at.programs && !at.pdf && !at.pictures ? [`${nameOf(at.ai)} does not take this question.`, `${KEPT} Not every AI can use tool programs. Ask without them, or choose another AI.`, WITHOUT] : [`${nameOf(at.ai)} does not take this question.`,
    `${KEPT} ${at.pdf ? "The PDF may be the reason. Take out its password, or send a part of it. " : at.pictures ? "The picture may be the reason. " : ""}${
      at.programs ? "Not every AI can use tool programs either. " : ""}Another AI can answer them.`, other(at)],
  limit: () => ["Your spending limit is older than this version of AMC.",
    html`${KEPT} Look at the limit and sign it again in the terminal: <code>amc budgets sign</code>`, AGAIN],
  stop: ({ stop }) => [stop?.holds ? stopWords(stop) : "This chat reached the limit that you chose for it.", `${KEPT} They go out when you go on.`, stop?.holds && !stop.fixed ? wayPast(stop) : NEW],
  month: ({ why }) => [why || "You reached your limit for this month.", KEPT, ["Open Settings", { to: "./settings#limit.month-usd" }]],
  uncounted: ({ ai }) => [`AMC does not know what ${nameOf(ai)} costs, so it cannot count it for your limit for a month.`, `${KEPT} Send them all the same?`, ["Send them all the same", { act: "again" }]],
  pictureLimit: () => ["This workspace has a limit in dollars, and that limit does not cover pictures or PDFs.",
    `${KEPT} Send them without the file, or ask the owner.`, AGAIN],
  day: () => ["This workspace reached its limit for today.", `${KEPT} An owner can review the limits in House rules.`, HOUSE],
  minute: () => ["That was too much for one minute.", `${KEPT} Send them again in a minute.`, AGAIN],
  unsized: () => ["AMC cannot tell how much an earlier question used, so it stopped here.",
    html`${KEPT} After checking the earlier requests, an owner can accept the unknown usage in the terminal with <code>amc budgets reset --agent default --accept-unknown</code>`, AGAIN],
  unpriced: ({ ai }) => [`AMC has no signed price for ${nameOf(ai)}, and this workspace has a limit in dollars.`,
    `${KEPT} An owner can review the limits in House rules.`, HOUSE],
  toolong: () => ["That is too long for the small AI.", `${KEPT} Ask in fewer words, or let another AI answer.`, CHANGE],
  signs: () => ["The small AI cannot read the signs <|.", `${KEPT} Take them out, then send your words again.`, CHANGE],
  thinking: ({ ai }) => [`${nameOf(ai)} thought until its answer had no room left.`, `${KEPT} Ask for less at once.`, CHANGE],
  summary: () => ["OpenAI gives summaries only to organisations that it has checked.", `${KEPT} Ask without a summary, or have yours checked at OpenAI.`,
    ["Ask without a summary", { act: "ask-bare" }]],
  refusal: ({ ai }) => [`${nameOf(ai)} stopped this answer because of its own rules.`,
    `${KEPT} Ask in other words, or let another AI answer.`, CHANGE],
  overlong: ({ ai, short }) => [`This chat is too long for ${nameOf(ai)}.`, `${KEPT} ${short ? "Shorten the chat, or ask in a new one." : "A new chat has room for them. This one stays as it is."}`, NEW],
  empty: ({ ai }) => [`${nameOf(ai)} gave an empty answer.`, KEPT, AGAIN],
  full: ({ copy }) => ["This chat is full.", ...(copy ? [`${KEPT} A copy of this chat has room for them, with all that was said. It takes the place of this one in the list.`, ["Go on in a copy", { act: "copy-full", val: copy }]]
    : [`${KEPT} A new chat has room for them. This one stays as it is.`, NEW])],
  closed: () => ["This chat cannot go on.", `${KEPT} A new chat can take them. What was said here stays.`, NEW],
  setup: ({ why }) => ["This set-up does not fit any more.", `${KEPT} ${why}`, NEW],
  nocopy: ({ why }) => ["AMC could not copy this chat for the other AI.", `${KEPT} ${why}`, NEW],
  private: ({ why }) => ["AMC did not send this in a private chat.", `${KEPT} ${why}`, NEW],
  many: () => ["AMC has no room for another chat.",
    `${KEPT} Close a chat for good that you do not need. Then try again.`, AGAIN],
  long: () => ["That is too much for one message.", `${KEPT} Make them shorter, or send a part of them.`, CHANGE],
  four: () => ["Four chats are being answered right now.", `${KEPT} They can go when one of the four is done.`, AGAIN],
  restarted: ({ closed, longer }) => ["AMC stopped before the answer was complete.", `${KEPT} ${closed
    ? `This chat cannot go on, but a new one can take ${longer ? "all that was said" : "them"}.` : "Ask again to get a whole answer."}`, !closed ? AGAIN : longer ? ON : NEW],
  agentRules: () => ["AMC could not check the rules of this agent.",
    html`Run <code>amc verify all</code>. If you restored the store on purpose or accepted a repair, run
      <code>amc session accept-head --reason "&lt;why&gt;"</code> yourself in a terminal with the vault passphrase or an owner sign-in.
      If the agent is still refused, an owner must check and save its rules again.`, HOUSE],
  planRules: () => ["AMC cannot read the rules of this agent.", `${KEPT} Nothing was sent, because this chat may not start without them. The plan of the agent writes them anew when it is carried out: Job first, then Rules.`, ["Open Agents", { to: "./fleet" }]],
  hook: () => ["One of your hooks refused this question.", "Look at it on the page Hooks. Nothing was sent.", HOOKS],
  hooksWait: () => ["AMC cannot use the hooks here as they are now.", "Look at them on the page Hooks. Nothing was sent.", HOOKS],
  rule: ({ agent }) => ["A rule of this workspace stopped the answer.", "The record says which rule it was.", evidence("Open the record", agent)],
  rules: (at) => [`The rules of this workspace keep your words from ${companyOf(at.ai)}.`,
    `${KEPT} Another AI can answer them.`, other(at)],
  proxyUnreadable: ({ owner }) => ["AMC cannot use the proxy that this computer names.", html`${KEPT} Nothing was sent. In the terminal, <code>amc doctor</code> says why.`, owner ? NETWORK : AGAIN],
  proxyAway: ({ owner }) => ["AMC does not reach the proxy of your company.", `${KEPT} Nothing was sent. Ask whoever looks after your network.`, owner ? NETWORK : AGAIN],
  proxySignIn: () => ["The proxy of your company wants a name and a password.",
    html`${KEPT} Nothing was sent. Put them into <code>HTTPS_PROXY</code> in your own shell and start AMC there. AMC does not show or store them.`, AGAIN],
  proxyRefuses: ({ ai }) => [`The proxy of your company does not let requests to ${companyOf(ai)} through.`,
    `${KEPT} Nothing was sent. Ask whoever looks after your network.`, AGAIN],
  certificateUnknown: ({ ai, owner }) => [`This computer does not trust the certificate of ${companyOf(ai)}.`,
    `${KEPT} AMC did not connect, and nothing was sent. If your company looks into encrypted traffic, ask for its certificate file and name it in Settings, This computer.`, owner ? NETWORK : AGAIN],
  certificateEnded: ({ ai }) => [`The certificate of ${companyOf(ai)} has ended.`, `${KEPT} AMC did not connect, and nothing was sent. Check the date of this computer.`, AGAIN],
  certificateOther: ({ ai }) => [`AMC did not get the certificate of ${companyOf(ai)}, but one of another address.`,
    `${KEPT} AMC did not connect, and nothing was sent. Ask whoever looks after your network.`, AGAIN],
  addresses: ({ owner }) => ["AMC cannot check where questions for an AI go.", html`${KEPT} Nothing was sent. The signed file with the addresses does not check out. An owner
    can put it back from a copy, or start again with the usual addresses in the terminal: <code>amc models address --reset</code>`, owner ? AGAIN : CHOOSE],
  moved: () => ["An owner gave this AI another address.", `${KEPT} Nothing went to the old address. Send them again: AMC then uses the new one.`, AGAIN],
  locked: ({ why }) => ["The place where AMC keeps your keys is locked.", why || `${KEPT} Unlock it, then try again.`, AGAIN],
  untrusted: () => ["This computer does not trust this folder yet.",
    `${KEPT} Its settings may come from somebody else. Look at them first. Then send your words again.`, ["Look at it and decide…", { act: "fo-trust" }]],
  neverClosed: () => ["The record of this folder has a part that was never closed.", html`${KEPT} AMC starts no chat before it is closed. In a terminal,
    <code>amc verify --repair</code> shows it and changes nothing. Then <code>amc verify --repair --apply</code> closes it.`, AGAIN],
  differentRecord: () => [DIFFERENT_RECORD, recordCheck(), AGAIN],
  broken: () => ["The record of this folder does not check out.", recordCheck(), AGAIN],
  way: ({ why }) => ["AMC cannot work in this way here.", `${why ?? ""} ${KEPT} Choose another way of working at the message box.`.trim(), AGAIN],
  copy: ({ why }) => ["AMC cannot use the copy of the folder here.", `${why ?? ""} ${KEPT}`.trim(), ["Take my words into a new chat", { act: "copy-new" }]],
  unstarted: () => ["AMC could not start this chat.", KEPT, AGAIN],
  message: ({ why }) => ["AMC did not send this message.", /^(This|AMC) /.test(why ?? "") ? `${why} ${KEPT}` : `${KEPT} Check what goes along with them.`, CHANGE],
  web: () => ["This AI cannot search the web here.", "Choose another AI or ask without the web.", PLAIN],
  webBlocked: () => ["Web search is off here.", "Ask without the web or check with an owner.", PLAIN],
  skill: ({ why }) => [why || "AMC could not start this skill.",
    `${KEPT} Write / alone to see what there is. The AI gets words that do not begin with /.`, CHANGE],
  choice: ({ why }) => [why || "AMC cannot use a choice that you made for this chat.", KEPT, ["Change it", { act: "tune" }]],
  webRefused: () => ["The AI company refused the web search.", "Check your key and search settings or ask without the web.", PLAIN],
  newRules: ({ copy, begun, copyingRules }) => begun ? ["The rules for this folder changed since this chat began.", ...(copy ? [`${KEPT} The chat can go on in a copy, and they go out there. The copy takes its place in the list.`, ["Go on under the new rules", { act: "new-rules", busy: copyingRules === copy }]] : [`${KEPT} A new chat can take them.`, NEW])]
    : ["The rules for this folder changed since you chose it.", `${KEPT} Your chat begins with the new ones.`, ["Send them now", { act: "again" }]],
  folder: () => ["The AI cannot use the folder right now.", `${KEPT} They can go without the folder.`,
    ["Ask without the folder", { act: "ask-plain" }]],
  unknown: ({ ai }) => [`No answer came from ${madeUp(ai) ? "AMC" : companyOf(ai)}.`, KEPT, AGAIN]
};

/** What the codes of AMC mean for a person: first a refused request, then the reasons why an answer failed. */
const KINDS = {
  AMC_RECORDS_BUSY: "busyRecords", AMC_RECORDS_BUSY_BEFORE_SEND: "busyStart",
  NATIVE_AMC_RECORDS_BUSY: "busyRecords", NATIVE_AMC_RECORDS_BUSY_BEFORE_SEND: "busyStart",
  NATIVE_INPUT_INVALID: "message", NATIVE_WAY_REFUSED: "way", SMALL_CHANGES_REFUSED: "way", COPY_REFUSED: "copy", NATIVE_COPY_REFUSED: "copy",
  NATIVE_MCP_NOT_READY: "programs", NATIVE_MCP_TWICE: "programs", NATIVE_MCP_TOO_MANY: "programs", NATIVE_MCP_NEEDED: "programs",
  NATIVE_MCP_OWNER: "programs", NATIVE_MCP_WATCHED: "programs", NATIVE_MCP_CHANGED: "programsChanged",
  NATIVE_ORIGIN_REQUIRED: "origin", NATIVE_HOST_DENIED: "origin", NATIVE_ORIGIN_DENIED: "origin",
  NATIVE_READ_ONLY: "signatures", NATIVE_CHAT_STOP_REACHED: "stop", NATIVE_MONTH_USED_UP: "month", NATIVE_MONTH_UNCOUNTED: "month", NATIVE_EVIDENCE_UNAVAILABLE: "closed", ACCOUNT_NEEDED: "account",
  NATIVE_PROXY_UNUSABLE: "proxy", PROXY_UNUSABLE: "proxy", NATIVE_AGENT_KEY: "proxy", NATIVE_PERSON_ONLY: "person", NATIVE_CREDENTIAL_MISSING: "missing",
  NATIVE_CREDENTIAL_LOCKED: "locked", NATIVE_TURN_LIMIT: "full", NATIVE_CHAT_TOO_LONG: "full", NATIVE_TASK_RECORD_FULL: "full",
  NATIVE_INPUT_TOO_LARGE: "long", NATIVE_TASK_HISTORY_LIMIT: "many", NATIVE_CAPACITY: "four", CHAT_MOVED_ON: "window",
  NATIVE_TASK_CONTINUED: "window", NATIVE_TASK_CHANGED: "window", NATIVE_STALE_REVISION: "window", NATIVE_TURN_BUSY: "window", NATIVE_TOOLS_NOT_READY: "folder",
  NATIVE_FAST_UNAVAILABLE: "slow", NATIVE_WEB_UNAVAILABLE: "web", NATIVE_WEB_BLOCKED: "webBlocked", NATIVE_WEB_SITES: "choice", NATIVE_VALUE_REFUSED: "choice", NATIVE_SKILL_NOT_STARTED: "skill", WEB_REFUSED: "webRefused",
  NATIVE_SCOPE_CHANGED: "newRules", NATIVE_WORKSPACE_NOT_TRUSTED: "untrusted", NATIVE_RESIDENCY_REFUSED: "rules",
  AMC_EVIDENCE_INTEGRITY: "broken", NATIVE_NOT_RESUMABLE: "closed", NATIVE_RECOVERY_REFUSED: "closed", NATIVE_RESUME_REFUSED: "closed", NATIVE_TASK_CLOSED: "closed",
  NATIVE_TASK_ARCHIVED: "closed", NATIVE_TASK_DESCRIPTOR_UNTRUSTED: "closed", NATIVE_ALREADY_ACTIVE: "window",
  NATIVE_OPERATION_BUSY: "window", NATIVE_INPUT_UNSUPPORTED: "cannot", NATIVE_INPUT_NOT_NEGOTIATED: "cannot",
  NATIVE_SHUTTING_DOWN: "amc", NATIVE_SETUPS_NOT_SIGNED: "setup", NATIVE_SETUP_GONE: "setup", NATIVE_SETUP_CHANGED: "setup", NATIVE_SETUP_OTHER_AI: "setup",
  NATIVE_SETUP_LOOSER: "setup", NATIVE_SETUP_TOOLS_CHANGED: "setup", NATIVE_SETUP_FIXED: "setup",
  NATIVE_CHATGPT_SIGN_IN: "signin", NATIVE_CHATGPT_LATER: "fault", A4_CHATGPT_SIGN_IN: "signin", A4_CHATGPT_LATER: "fault",
  AIS_UNTRUSTED: "untrusted", NATIVE_AIS_UNTRUSTED: "untrusted", AIS_BROKEN: "addresses", AIS_UNREADABLE: "addresses", NATIVE_AIS_UNREADABLE: "addresses", OTHER_ADDRESS: "moved", NATIVE_OTHER_ADDRESS: "moved",
  A4_KEY_MISSING: "missing", A4_KEY_REFUSED: "refused", A4_KEY_STORE_LOCKED: "locked", A4_KEY_STORE_UNUSABLE: "locked",
  A4_MODELS_UNAVAILABLE: "off", PLAN_USED_UP: "plan", PLAN_NOT_ALLOWED: "planless", SIGN_IN_AGAIN: "signin", AI_BUSY: "fault",
  AI_CANNOT: "cannot", NO_CONTACT: "away", KEY_REFUSED: "refused", KEY_PROGRAM: "keyProgram", QUOTA: "used", OLD_SPENDING_LIMIT: "limit",
  DAY_LIMIT: "day", MINUTE_LIMIT: "minute", SIZE_UNKNOWN: "unsized", NO_PRICE: "unpriced", PICTURE_LIMIT: "pictureLimit",
  DEVICE_LENGTH: "toolong", DEVICE_MARK: "signs", THINKING_LIMIT: "thinking", SUMMARY_REFUSED: "summary",
  AI_REFUSED: "refusal", CHAT_TOO_LONG: "overlong",
  PROXY_UNREADABLE: "proxyUnreadable", PROXY_AWAY: "proxyAway", PROXY_SIGN_IN: "proxySignIn", PROXY_REFUSES: "proxyRefuses",
  CERTIFICATE_UNKNOWN: "certificateUnknown", CERTIFICATE_ENDED: "certificateEnded", CERTIFICATE_OTHER: "certificateOther"
};

/** The list of the AIs of a company: two companies have none, and only an owner may ask for the others. */
const NO_LIST = ["A4_MODELS_UNAVAILABLE", "A4_LOCAL_OWNER_ONLY"];

/** AMC copies the words of a chat to another AI. A chat with pictures, for example, it does not copy, and it says why. */
const NO_COPY = /^NATIVE_FORK_/;

/** Why a chat never began: AMC says it in a sentence, without a code. */
const NEVER_BEGAN = [
  [/^AMC_EVIDENCE_INTEGRITY:/, "broken"], [/^The agent's (prompt pack|A4 context plugin) /, "planRules"],
  [/a chat here needs it/, "programs"], [/no key for this AI company/, "missing"], [/key store|cannot open the keys/, "locked"],
  [/amc trust workspace/, "untrusted"], [/Sign in to ChatGPT/, "signin"], [/ proxy .*Nothing was sent\.$|kind of proxy/, "proxy"]
];

/** The sentence of AMC about the signed file with the addresses stands inside others, for example when a chat cannot start again. */
const noAddresses = (words) => typeof words === "string" && words.includes("cannot check the file .amc/ais.yaml");

const neverClosed = (words) => typeof words === "string" && words.includes("has a part that was never closed");
// A chat in a copy can get the reason from readAgentRules before the turn starts.
const differentRecord = (words) => typeof words === "string" &&
  (words.startsWith(DIFFERENT_RECORD) || words.startsWith("AMC cannot check the rules of this agent. Its store is not complete."));
/** Every sentence of AMC about a record that does not check out names this command. A new chat would end in the same way. */
const brokenRecord = (words) => typeof words === "string" && words.includes("amc session check");

/** The cards of a bad end that do not know the reason, and the words of AMC that say the same as one of them. */
export const NO_REASON = ["unknown", "unstarted", "restarted"];
const SAME = ["AMC could not start this chat. Check your settings and try again.",
  "AMC stopped before the last answer was finished. It did not send your message a second time. Read the chat, then go on with your next message."];
const RECORDED = /The signed native turn ended with \w+; no successful task is claimed\./;
/** The words of AMC about a chat, without the facts that stand on their own (cleanup) and without what the card says already.
 *  `recorded` is the sentence for a person who reads the record. */
export function serverWords({ error, cleanup = [] }, fail) {
  const words = [...cleanup, ...(NO_REASON.includes(fail?.kind) ? SAME : [])].reduce((rest, said) => rest.replaceAll(said, ""), error ?? "");
  return { plain: words.replace(RECORDED, "").trim(), recorded: words.match(RECORDED)?.[0] };
}

/** What a refused request means. AMC gave no answer at all when there is no status. */
export function kindOf(error, ai) {
  if (error?.message?.startsWith?.(rulesNotice)) return "aiRules";
  if (noAddresses(error?.message)) return "addresses";
  if (neverClosed(error?.message)) return "neverClosed";
  if (differentRecord(error?.message)) return "differentRecord";
  if (brokenRecord(error?.message)) return "broken";
  if (!error?.status && !error?.code) return "amc";
  if (error.status === 401) return "out";
  if (NO_LIST.includes(error.code) && !onThisComputer(ai)) return "nameless";
  if (NO_COPY.test(error.code)) return "nocopy";
  if (error.code?.startsWith("NATIVE_PRIVATE_")) return "private";
  return KINDS[error.code] ?? (error.status === 403 ? "reader" : error.status >= 500 ? "amc" : "unknown");
}

/** How the last answer of a chat ended badly, or null when it did not. */
export function endedBadly(task, turn) {
  const { state, turnEndReason: end, history, failure, error } = task;
  if (task.continuedBy) return null; // it goes on in the next chat, so there is nothing to try again here
  if (error?.startsWith?.(rulesNotice)) return "aiRules";
  if (noAddresses(error)) return "addresses";
  if (neverClosed(error)) return "neverClosed";
  if (differentRecord(error)) return "differentRecord";
  if (brokenRecord(error)) return "broken";
  if (failure) {
    if (task.fast && ["AI_BUSY", "AI_CANNOT"].includes(failure.code)) return "slow";
    return failure.code === "NO_CONTACT" && onThisComputer(task) ? "off" : KINDS[failure.code] ?? "unknown";
  }
  if (task.stop) return null; // the line under the answer says it (stopAt.js)
  if (state === "failed" && typeof error === "string" && error.startsWith("AMC could not check the rules of this agent, so nothing runs for it.")) return "agentRules";
  // The fixed words of AMC for a question that a hook refused, and for hooks that it cannot use (src/agent/nativeFailureGuidance.ts).
  if (state === "failed" && /^A prompt hook in this workspace refused /.test(error)) return "hook";
  if (state === "failed" && /^The hooks that count in this workspace /.test(error)) return "hooksWait";
  if (end === "blocked") return task.handed && !task.handed.answered ? null : "rule"; // an answer that hands something over ends in the same way
  if (end === "interrupted" || (end === "cancelled" && error)) return "restarted"; // an error: AMC itself broke off
  if (state === "failed" && history?.status === "not-started") {
    if (error === `${WRITING} For this request, AMC sent nothing to an AI. Try again when the other program finishes.`) return "busyStart";
    return NEVER_BEGAN.find(([words]) => words.test(error))?.[1] ?? "unstarted";
  }
  if (state === "failed") return end ? "unknown" : "restarted";
  if (end === "error") return "unknown";
  if (end !== "complete" || !turn || turn.say || turn.steps.length > 0) return null;
  return error ? "restarted" : "empty"; // an error: AMC stopped in the middle, and the end is the one of the answer before
}

/** The one sentence that says what happened. */
export const whatHappened = (kind, ai) => (FAILS[kind] ?? FAILS.unknown)({ ai })[0];

/** @param {{ kind: string, ai: object, agent?: string, other?: object, text?: string, why?: string, returnsAt?: number, pictures?: boolean,
 *  closed?: boolean, longer?: boolean, programs?: boolean, owner?: boolean, copy?: string | false, copyingRules?: string, next?: {name: string, online: boolean, sentence: string} }} fail
 *  @param {unknown} [more] what stands at the end of the card (later.js) */
export function failCard(fail, more = "") {
  const [title, text, help] = (FAILS[fail.kind] ?? FAILS.unknown)(fail);
  // No record holds a question that a hook refused, so only the window that asked still has its words for a second press.
  const second = fail.text && (fail.live || fail.why) && { hook: CHANGE, hooksWait: AGAIN }[fail.kind];
  const next = fail.kind !== "aiRules" && fail.next, shorter = fail.kind === "overlong" && fail.short && btn("Shorten now", { act: "shorten", quiet: Boolean(next) });
  if (next && fail.goes) return html`<p class="c-note" role="status">${ico("retry", 18)}<span>${takingOver(fail)}</span></p>`;
  if (next) return html`<div class="c-fail" data-result>${ico("alert", 24)}<div><h2>${title}</h2>
    <div class="actions">${btn("Ask " + next.name + " instead" + (next.online ? ", online" : ""), { act: "ask-next", go: true })}
      ${btn(CHOOSE[0], { act: "who", quiet: true })}${shorter}</div><p>${next.sentence}</p>
      ${fail.kind === "away" && fail.through && html`<p>AMC asked ${companyOf(fail.ai)} through the proxy ${fail.through}.</p>`}${more}</div></div>`;
  return html`<div class="c-fail" data-result>${ico("alert", 24)}<div><h2>${title}</h2><p>${text}</p>
    <div class="actions">${btn(help[0], { ...help[1], go: true })}${shorter}${fail.kind === "many" && btn("Choose chats to close", { act: "make-room" })}${["busyRecords", "choice", "untrusted"].includes(fail.kind) && btn(...AGAIN)}${second && btn(...second)}</div>${more}</div></div>`;
}
