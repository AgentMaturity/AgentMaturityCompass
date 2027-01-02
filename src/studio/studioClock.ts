/** What Studio does by itself while it runs: the copies of the plan, the texts of closed chats, and the attack tests of the night. */
import type { EventEmitter } from "node:events";
import { watchCopyPlan } from "../ops/backup/copyPlan.js";
import { watchClosedChats } from "./closedChatWords.js";
/** The tick does not wait for Studio to be ready: a failed attack test ends that, and the tests have to run again to open it. */
export { endNightTests, nightTestsTick } from "../loop/nightRun.js";

/** Starts the two watches, and ends them with the server. */
export function watchByTheClock(server: EventEmitter, workspace: string, mayWork: () => boolean): void {
  for (const watch of [watchCopyPlan, watchClosedChats]) server.once("close", watch(workspace, mayWork));
}
