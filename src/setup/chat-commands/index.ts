import { again } from "./again.js";
import { allowed } from "./allowed.js";
import { bookmark, bookmarks } from "./bookmarks.js";
import { btw } from "./btw.js";
import { checks } from "./checks.js";
import { clear } from "./clear.js";
import { commit } from "./commit.js";
import type { ChatCommand } from "./command.js";
import { compact } from "./compact.js";
import { context } from "./context.js";
import { copy } from "./copy.js";
import { cost } from "./cost.js";
import { diff } from "./diff.js";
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
import { pr } from "./pullRequest.js";
import { queue } from "./queue.js";
import { receipt } from "./receipt.js";
import { resume } from "./resume.js";
import { rewind } from "./rewind.js";
import { rules } from "./rules.js";
import { show } from "./show.js";
import { status } from "./status.js";
import { steer } from "./steer.js";
import { withdraw } from "./withdraw.js";

/** The commands of the terminal chat, in the order of /help. */
export const CHAT_COMMANDS: readonly ChatCommand[] = [help, status, model, effort, mode, plan, steer, queue, edit, btw, clear, show, copy, exportPage, receipt, inspect, verify, context, compact, fork, resume, mcp,
  extensions, load, unload, cost, diff, rewind, checks, commit, pr, rules, allowed, again, withdraw, bookmark, bookmarks, exit];
