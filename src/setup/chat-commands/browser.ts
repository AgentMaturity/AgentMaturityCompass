import { runningStudioBridgeBase } from "../../studio/studioBridge.js";
import { openExternalUrl } from "../../utils/openExternalUrl.js";
import { renderNativeGuideCommand } from "../nativeFirstUseGuide.js";
import type { ChatCommand } from "./command.js";

export const browser: ChatCommand = {
  name: "browser",
  group: "see",
  needsChat: true,
  description: "Read this chat in your browser",
  async run(_, { workspace, agentId, sessionId, say, log }) {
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
