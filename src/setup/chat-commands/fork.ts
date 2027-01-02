import { planChatBack } from "../../session/sessionRewind.js";
import { signChatBack } from "../../session/sessionRewindApply.js";
import { answerOf, chatHistory, filesOfAnswer } from "../../session/sessionRewindChanges.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import { companyName } from "../../you/aboutYouCompanies.js";
import { chatCopyFor, copyWords, endsEarlier, orInChatBefore, type ChatCopy } from "../nativeChatCopies.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { mayLeaveSteps } from "./own.js";

/** Writes down where the next copy of this chat ends. The files stay as they are. */
function endsAfter({ workspace, own }: ChatCommandView, sessionId: string, answer: number, copy: ChatCopy): () => void {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new Error(`Only a person at a terminal can do this, and ${operatorRefusalText(operator)}. Nothing was changed.`);
  const plan = planChatBack(workspace, sessionId, chatHistory(workspace, sessionId), answer, copyWords(copy));
  return () => { own.openVault(); signChatBack(plan); };
}

export const fork: ChatCommand = {
  name: "fork",
  also: ["branch", "clone"],
  group: "chat",
  words: "[2|cancel]",
  needsChat: true,
  description: "Go on in a copy of this chat",
  changes: true,
  async run(words, chat) {
    const { workspace, sessionId } = chat, id = sessionId!, copyNow = (): ChatCopy => chatCopyFor(workspace, id, { provider: chat.provider, tools: chat.tools, written: true });
    if (words === "cancel") {
      if (!chat.copyWaits) { chat.say("No copy waits."); return; }
      chat.change({ copy: false });
      const ai = chat.provider === "stub" ? "made-up answers" : `${escapeTerminalControls(chat.model ?? "")} (${companyName(chat.provider)})`;
      chat.say(`There is no copy any more. Your next question ${chat.sessionId === null ? "starts a new chat" : "goes on in this chat"} with ${ai}.`);
      // The person stays with the whole chat, so a later copy of it is whole too.
      try { const early = endsEarlier(workspace, id); if (early !== null) endsAfter(chat, id, early.last, copyNow())(); }
      catch { chat.error("AMC could not write this down. Until your next question a copy of that chat still ends earlier."); }
      return;
    }
    if (chat.copyWaits) { chat.say("Your next question goes on in a copy already. /fork cancel takes it back."); return; }
    if (words !== "" && !/^[1-9][0-9]{0,8}$/.test(words)) throw new Error("Type /fork for the whole chat, or /fork 2 for a copy that ends after answer 2.");
    const rows = words === "" ? null : chatHistory(workspace, id), asked = rows === null ? null : orInChatBefore(workspace, id, () => answerOf(rows, Number(words)));
    const answer = asked === null || asked.answer === asked.answers ? null : asked.answer, how = copyNow(), early = answer === null ? endsEarlier(workspace, id) : null;
    const write = answer !== null ? endsAfter(chat, id, answer, how) : early?.filesStay ? endsAfter(chat, id, early.last, how) : null;
    if (!await mayLeaveSteps(chat)(how === "written")) { chat.say("Nothing was changed."); return; }
    write?.();
    chat.change({ copy: how === "written" ? "written" : true });
    const end = answer !== null ? ` that ends after answer ${answer}` : early !== null && !early.filesStay ? ` that ends before answer ${early.at + 1}, where you put the files back` : "";
    chat.say(`Your next question goes on in a copy of this chat${end}. This chat stays as it is. /fork cancel takes it back.`);
    if (answer !== null && filesOfAnswer(workspace, rows!, answer + 1, true).length > 0) chat.say("The files stay as they are now. In the copy the AI does not know what later answers changed in them.");
  }
};
