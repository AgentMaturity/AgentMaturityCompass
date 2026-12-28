import { setTimeout as after } from "node:timers/promises";
import { chatBackground } from "../sdk/nativeSdkLaunch.js";
import type { Entry } from "./nativeTaskEntry.js";

/** How long the program of a chat may take to say whether a command runs. Shorter than the time between two looks at the chats. */
const ANSWER_MS = 5_000;

/**
 * A chat that was quiet for a while comes to rest: its program ends, and so do the commands that the AI started in the
 * background. As long as one of them runs, for example a test server, the chat stays. Its longest time still ends it, and it
 * still gives its place to a chat that needs one (nativeTaskWake.ts). Work that keeps its place comes to rest as before, and
 * so does a program that does not answer in time.
 */
export function nativeTaskRest(stop: (entry: Entry) => Promise<void>): (entry: Entry) => Promise<void> {
  return async entry => {
    const { client, session, descriptor: { detached, trial } } = entry;
    const stays = client && session && !detached && !trial && await Promise.race([
      chatBackground(client, session.sessionId).then(({ commands }) => commands.some(({ state }) => state === "runs"), () => false),
      after(ANSWER_MS, false, { ref: false })
    ]);
    // A message can have come meanwhile, or another program works for this chat now.
    if (entry.client !== client || entry.finishing || entry.turn || entry.state === "running") return;
    if (stays) entry.touchedAt = Date.now(); else await stop(entry);
  };
}
