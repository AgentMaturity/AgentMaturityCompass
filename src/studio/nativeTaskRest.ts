import { setTimeout as after } from "node:timers/promises";
import type { BackgroundCommand } from "../agent/nativeBackground.js";
import { chatBackground } from "../sdk/nativeSdkLaunch.js";
import type { Entry } from "./nativeTaskEntry.js";

/** How long the program of a chat may take to say whether a command runs. Shorter than the time between two looks at the chats. */
const ANSWER_MS = 5_000;

/** The background commands of an open chat. None when its program does not answer in time. */
export const commandsOf = async ({ client, session }: Entry): Promise<readonly BackgroundCommand[]> => client && session ? Promise.race([
  chatBackground(client, session.sessionId).then(({ commands }) => commands, () => []), after(ANSWER_MS, [], { ref: false })
]) : [];

/** The program of a quiet chat ends now, and its commands with it. Its person still reads what became of them, until the chat starts again. */
export function keepCommands(entry: Entry, commands: readonly BackgroundCommand[]): void {
  if (commands.length === 0) return;
  const endedAt = Date.now(), gaveWay = commands.filter(({ state }) => state === "runs").map(({ command }) => command);
  entry.background = { commands: commands.map(one => one.state === "ended" ? one : { ...one, state: "ended", ended: "stopped", endedAt }), ...(gaveWay.length > 0 && { gaveWay }) };
}

/**
 * A chat that was quiet for a while comes to rest: its program ends, and so do the commands that the AI started in the
 * background. As long as one of them runs, for example a test server, the chat stays. Its longest time still ends it, and it
 * still gives its place to a chat that needs one (nativeTaskWake.ts). Work that keeps its place comes to rest as before, and
 * so does a program that does not answer in time.
 */
export function nativeTaskRest(stop: (entry: Entry) => Promise<void>): (entry: Entry) => Promise<void> {
  return async entry => {
    const { client, descriptor: { detached, trial } } = entry;
    const commands = detached || trial ? [] : await commandsOf(entry);
    // A message can have come meanwhile, or another program works for this chat now.
    if (entry.client !== client || entry.finishing || entry.turn || entry.state === "running") return;
    if (commands.some(({ state }) => state === "runs")) { entry.touchedAt = Date.now(); return; }
    keepCommands(entry, commands);
    await stop(entry);
  };
}
