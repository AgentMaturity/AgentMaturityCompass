import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { renderMarkdown } from "../../utils/terminalMarkdown.js";
import { chatCopyFor, copyFlags, type ChatCopy } from "../nativeChatCopies.js";
import { whyNoAnswer } from "../nativeChatFailure.js";
import { assertMonth } from "../../studio/personMonth.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { attachAllowedFiles } from "../nativeChatInput.js";
import { parseNativeChatResult } from "../nativeChatResult.js";
import { usageInWords } from "../nativeChatSummary.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { answerText } from "./copy.js";

/** The switches of the chat that a side question takes too: which AI, where it is, which key, and how long an answer may be. */
const ROUTE = ["--provider", "--model", "--base-url", "--credential", "--credentials-home", "--credentials-file", "--max-tokens", "--context-window"];
const THINKING = ["--effort", "--thinking", "--reasoning-effort", "--thinking-budget"];
const AS_IT_WAS = "This chat goes on as it was.";

/** The copy in which the AI knows what was said. Throws words for the person when there is none. */
function copyOf({ workspace, provider }: ChatCommandView, sessionId: string): ChatCopy {
  try {
    const copy = chatCopyFor(workspace, sessionId, { provider, tools: "none", written: true });
    return copy === "whole" && provider === "deepseek" ? "written" : copy; // DeepSeek reads earlier steps only in a chat with tools
  } catch { /* the sentence below says it */ }
  throw new Error("AMC cannot copy this chat yet, so a side question would not know what was said. Ask it in the chat itself, or in a new one (/new).");
}

/** One question in a signed copy of the chat, without tools. The chat itself gets no row, and its AI never sees the question. */
async function ask(chat: ChatCommandView, sessionId: string, words: string): Promise<void> {
  const { workspace, provider, model, tools, say, log, amc, switches } = chat, copy = copyOf(chat, sessionId), all = switches();
  assertMonth(workspace, terminalPerson(workspace), provider);
  const taken = (flags: readonly string[]) => flags.flatMap(flag => all.includes(flag) ? [flag, all[all.indexOf(flag) + 1]!] : []);
  say(provider === "stub" ? "This asks beside the chat. The answers are made up, so nothing is charged."
    : `This asks ${escapeTerminalControls(model ?? provider)} beside the chat, without tools. It reads ${copy === "written" ? "what you both wrote, not the steps" : "the chat"} again, and that costs its tokens again.`);
  const { prompt, notes, pictures } = await attachAllowedFiles(workspace, workspace, words, [], undefined, chat.agentId);
  if (pictures.length > 0) throw new Error("A picture or a PDF cannot go along with a side question. Nothing was sent.");
  notes.forEach(say);
  const ran = await amc(["agent-loop", "run", "--fork-from", sessionId, ...copyFlags(copy), "--tools", "none", "--json",
    ...taken(ROUTE), ...(tools === "none" ? taken(THINKING) : []), "--", "-"], /^\s*\//.test(prompt) ? `Question:\n${prompt}` : prompt);
  if (ran.cancelRequested) { say(`Stopped. ${AS_IT_WAS}`); return; }
  const result = parseNativeChatResult({ stdout: ran.stdout, truncated: ran.truncated, requestedSessionId: null, forkFrom: sessionId });
  const answer = ran.code === 0 && result.ok ? answerText(workspace, result.summary.sessionId) : null;
  if (!result.ok || answer === null) {
    const why = result.ok ? whyNoAnswer(result.summary, result.summary.endings.at(-1)?.turn, null) : null;
    throw new Error(`The side question got no answer. ${why === null ? "" : `${why} `}${AS_IT_WAS}`);
  }
  const line = "─".repeat(Math.min(process.stdout.columns ?? 60, 60));
  log(line);
  renderMarkdown(answer, process.stdout.columns ?? null).forEach(log);
  log(line);
  say(`Beside the chat · ${usageInWords(result.summary.usage, chat.own.free())}. ${AS_IT_WAS}`);
}

export const btw: ChatCommand = {
  name: "btw",
  also: ["side"],
  group: "chat",
  pro: true,
  needsChat: true,
  words: "[question]",
  description: "Ask something beside this chat",
  async run(words, chat) {
    if (words === "") throw new Error("Write the question behind /btw.");
    if (chat.copyWaits) throw new Error("This chat goes on in a copy with your next question. Ask it first.");
    await ask(chat, chat.sessionId!, words);
  }
};
