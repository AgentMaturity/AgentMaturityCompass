import { bookmark, bookmarks } from "./bookmarks.js";
import type { ChatCommand } from "./command.js";
import { cost } from "./cost.js";
import { instructions } from "./instructions.js";
import { remember } from "./remember.js";
import { style } from "./style.js";
import { withdraw } from "./withdraw.js";

/** The commands of the terminal chat that stand in files of their own, in the order of /help. The rest is in nativeInteractiveSession.ts. */
export const CHAT_COMMANDS: readonly ChatCommand[] = [cost, style, remember, instructions, withdraw, bookmark, bookmarks];
