import { bookmark, bookmarks } from "./bookmarks.js";
import { btw } from "./btw.js";
import { clear } from "./clear.js";
import type { ChatCommand } from "./command.js";
import { compact } from "./compact.js";
import { context } from "./context.js";
import { copy } from "./copy.js";
import { cost } from "./cost.js";
import { edit } from "./edit.js";
import { effort } from "./effort.js";
import { exit } from "./exit.js";
import { exportPage } from "./export.js";
import { extensions, load, unload } from "./extensions.js";
import { fork } from "./fork.js";
import { help } from "./help.js";
import { inspect, verify } from "./inspect.js";
import { mcp } from "./mcp.js";
import { mode } from "./mode.js";
import { model } from "./model.js";
import { plan } from "./plan.js";
import { queue } from "./queue.js";
import { receipt } from "./receipt.js";
import { resume } from "./resume.js";
import { show } from "./show.js";
import { status } from "./status.js";
import { steer } from "./steer.js";
import { instructions } from "./instructions.js";
import { remember } from "./remember.js";
import { style } from "./style.js";
import { told } from "./told.js";
import { withdraw } from "./withdraw.js";

/** The commands of the terminal chat, in the order of /help. */
export const CHAT_COMMANDS: readonly ChatCommand[] = [help, status, model, effort, style, mode, plan, steer, queue, edit, btw, clear, show, copy, exportPage, receipt, inspect, verify, context, told, compact, fork, resume, mcp,
  remember, instructions, extensions, load, unload, cost, withdraw, bookmark, bookmarks, exit];
