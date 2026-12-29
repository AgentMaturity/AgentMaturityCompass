import { listVerifiedUsers, usersConfigPath } from "../../auth/authApi.js";
import { firstPerson } from "../../auth/firstPerson.js";
import { runningStudioBridgeBase } from "../../studio/studioBridge.js";
import { pathExists } from "../../utils/fs.js";
import { openExternalUrl } from "../../utils/openExternalUrl.js";
import { renderNativeGuideCommand } from "../nativeFirstUseGuide.js";
import type { ChatCommand } from "./command.js";

export const browser: ChatCommand = {
  name: "browser",
  group: "see",
  needsChat: true,
  description: "Read this chat in your browser",
  async run(_, { workspace, agentId, sessionId, say, log, question, own }) {
    // The page shows a chat of the terminal only to somebody alone in this folder (seesTerminalChats in session/chatRows.ts).
    const users = pathExists(usersConfigPath(workspace)) ? listVerifiedUsers(workspace).users : [];
    if (users.length > 1) { say("Several people have an account in this folder. The record of a terminal chat does not say who wrote it, so the page shows none of them. /export saves this chat as a page for you."); return; }
    if (users.length === 0 || firstPerson(users) !== undefined) {
      say("The page shows a chat of the terminal only to you, so you need an account of your own there first.");
      const { linkTerminal } = await import("../../cli-account-commands.js");
      if (linkTerminal(workspace) && (await question("Make it now? Type y (Enter leaves it): "))?.trim().toLowerCase() === "y") {
        const made = own.hand(["account"]);
        if (made !== null) { await made; say("When you have your account, type /browser again. This chat then opens in the browser."); return; }
      }
      say("Type this in another terminal window to make one, then /browser again:");
      log(`  ${renderNativeGuideCommand({ cwd: workspace, argv: ["amc", "account"] })}`);
      return;
    }
    const origin = runningStudioBridgeBase(workspace); // an address of this computer, or null
    if (origin === null) {
      say("The page is not open yet: AMC does not run in this folder. Type this in another terminal window, then /browser again:");
      log(`  ${renderNativeGuideCommand({ cwd: workspace, argv: ["amc", "up"] })}`);
      return;
    }
    const url = `${origin}/console/chat?agent=${encodeURIComponent(agentId)}&chat=${encodeURIComponent(sessionId!)}`;
    say(openExternalUrl(url) ? "This chat opens in your browser. If nothing opens, use this address:" : "Open this address in your browser:");
    log(`  ${url}`);
    say("You read it there. To go on in the browser, leave this chat first with /exit.");
  }
};
