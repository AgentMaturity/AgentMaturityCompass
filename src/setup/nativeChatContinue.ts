/** `amc chat --continue` for a person: the newest chat of this folder goes on. An older one never takes its place without a word. */
import { continuedSession } from "../cli/agentLoopContinuityOptions.js";
import type { AgentLoopCliIo } from "../cli-agent-options.js";
import { resolveLatestSession } from "../session/latestSession.js";
import { unlockVault } from "../vault/vault.js";
import { holdsAnswer } from "./nativeChatCopies.js";
import { nameOf } from "./nativeChatOpening.js";
import type { NativeChatOptions } from "./nativeChatOptions.js";
import { chatVaultPassphrase, defaultChatVaultDeps } from "./nativeChatVault.js";
import { rowPicker } from "./starterAi.js";
import { plainLines } from "./terminalChoices.js";

/** What the person typed, with the chat to go on with. Null when there is none or the person takes none. A chat that another window has open is never taken away from it. */
export async function chatToContinue<T extends Partial<NativeChatOptions>>(io: AgentLoopCliIo, typed: T, context: { readonly workspace: string; readonly agentId: string }): Promise<T | null> {
  const { workspace } = context, latest = resolveLatestSession({ ...context, brokenOff: true }), { newerOpen } = latest;
  if (newerOpen === undefined) {
    const session = continuedSession(io, context, latest);
    return session === null ? null : { ...typed, session };
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { io.error("Your newest chat is open in another window. Close it there first."); io.fail(); return null; }
  // The names are locked with the keys of the folder. The chat itself asks for the passphrase, so nobody types it twice.
  const passphrase = await chatVaultPassphrase(workspace, { ...defaultChatVaultDeps(), ask: async () => null });
  if (passphrase !== null) unlockVault(workspace, passphrase);
  const copies = holdsAnswer(workspace, newerOpen), name = nameOf(workspace, newerOpen);
  io.log(`Your newest chat ${name.startsWith("“") ? `${name} ` : ""}is open in another window.${copies ? "" : " Its first answer is not finished, so there is nothing to copy yet."}`);
  const rows = [...(copies ? [{ name: "Go on in a copy of it here", value: "copy" }] : []),
    ...(latest.ok ? [{ name: `Go on with the chat before it: ${nameOf(workspace, latest.session.sessionId)}`, value: latest.session.sessionId }] : [])];
  if (rows.length === 0) return null;
  const plain = plainLines(workspace), lines = plain ? (await import("node:readline/promises")).createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    const taken = await rowPicker({ plain, log: io.log, ask: async question => await lines?.question(question) ?? null })("What do you want to do?", rows);
    if (taken === null) io.log("No chat was opened.");
    return taken === null ? null : taken === "copy" ? { ...typed, forkFrom: newerOpen, asBegun: true } : { ...typed, session: taken };
  } finally { lines?.close(); }
}
