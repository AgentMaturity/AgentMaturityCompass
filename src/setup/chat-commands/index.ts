import { bookmark, bookmarks } from "./bookmarks.js";
import { checks } from "./checks.js";
import { commit } from "./commit.js";
import type { ChatCommand } from "./command.js";
import { cost } from "./cost.js";
import { diff } from "./diff.js";
import { pr } from "./pullRequest.js";
import { rewind, undo } from "./rewind.js";
import { withdraw } from "./withdraw.js";

/** The commands of the terminal chat that stand in files of their own, in the order of /help. The rest is in nativeInteractiveSession.ts. */
export const CHAT_COMMANDS: readonly ChatCommand[] = [cost, diff, rewind, undo, checks, commit, pr, withdraw, bookmark, bookmarks];
