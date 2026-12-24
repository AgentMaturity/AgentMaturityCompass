import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { loadOpsPolicy } from "../../ops/policy.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { renderNativeGuideCommand } from "../nativeFirstUseGuide.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const there = (path: string): boolean => { try { lstatSync(path); return true; } catch { return false; } };
const texts = (many: number): string => `${many} text${many === 1 ? "" : "s"} of this chat ${many === 1 ? "is" : "are"}`;

/** Where the page goes: the name that the person typed, or one with the time. Throws words for the person. */
function placeFor(workspace: string, typed: string, now = new Date()): string {
  const name = typed.replace(/^(["'])(.*)\1$/, "$2").replace(/^~(?=[\\/])/, homedir());
  if (name === "") {
    const two = (part: number) => String(part).padStart(2, "0");
    const base = `chat-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
    for (let n = 1; ; n += 1) { const path = join(workspace, `${base}${n === 1 ? "" : `-${n}`}.html`); if (!there(path)) return path; }
  }
  const ending = extname(name).toLowerCase();
  if (ending === ".json") throw new Error("A sealed file needs a chat that is closed for good. The page can be checked too: /export report.html");
  if (ending !== "" && ending !== ".html" && ending !== ".htm") throw new Error("The page needs a name that ends in .html, as in /export report.html.");
  const path = resolve(workspace, ending === "" ? `${name}.html` : name), shown = escapeTerminalControls(basename(path));
  if (there(path)) throw new Error(`${shown} exists. Choose another name.`);
  if (!existsSync(dirname(path))) throw new Error(`There is no folder ${escapeTerminalControls(dirname(path))}. Nothing was written.`);
  return path;
}

/** Whether the rules of this folder keep every word of its record locked, also in a page. */
function wordsStayLocked(workspace: string): boolean {
  try { return loadOpsPolicy(workspace).opsPolicy.encryption.ledgerEncryptionEnabled === true; } catch { return false; } // The export says what is wrong.
}

/** What an AMC command printed as JSON, or null. */
function printed({ stdout, truncated }: { readonly stdout: string; readonly truncated: boolean }): Record<string, unknown> | null {
  try { const value: unknown = truncated ? null : JSON.parse(stdout); return typeof value === "object" && value !== null ? value as Record<string, unknown> : null; } catch { return null; }
}

async function write({ workspace, sessionId, say, log, question, amc }: ChatCommandView, typed: string): Promise<void> {
  const path = placeFor(workspace, typed), locked = wordsStayLocked(workspace);
  say(locked
    ? "The rules of this folder keep the words of its chats locked, so they cannot go into a page. AMC can write a page without them. That page still shows what ran and when, what you were asked, and the reasons you gave."
    : "The page will hold every word of this chat, and whoever gets the file can read it.");
  if ((await question("Write it? y or n: "))?.trim().toLowerCase() !== "y") { say("Nothing was written."); return; }
  const wrote = await amc(["session", "export", sessionId!, "--out", path, ...(locked ? [] : ["--include-content", "--decrypt-content"]), "--json"]), code = printed(wrote)?.monitorKeyFingerprint;
  if (wrote.code !== 0 || typeof code !== "string" || !/^[0-9a-f]{64}$/.test(code)) throw new Error("AMC did not write the page.");
  const check = printed(await amc(["session", "verify-export", path, "--expect-monitor", code, "--accept-unverifiable-content", "--json"]));
  const content = (check?.content ?? {}) as { readonly unavailable?: number; readonly unverifiable?: number }, missing = content.unavailable ?? 0, changed = content.unverifiable ?? 0;
  log(`The page: ${escapeTerminalControls(path)}`);
  if (check?.ok !== true) throw new Error("AMC could not check this page, so do not send it. /verify checks the record of this chat.");
  if (missing > 0) say(`${texts(missing)} missing in the page, because AMC could not read ${missing === 1 ? "it" : "them"}. Is this folder locked? amc vault unlock opens it.`);
  if (changed > 0) say(`${texts(changed)} shortened in the page or had a key or password taken out. The check cannot compare ${changed === 1 ? "it" : "them"} with the record.`);
  say("Whoever gets the page can check with AMC that nothing in it was changed:");
  log(`  ${renderNativeGuideCommand({ cwd: workspace, argv: ["amc", "session", "verify-export", escapeTerminalControls(basename(path)), ...(changed > 0 ? ["--accept-unverifiable-content"] : []), "--expect-monitor", code] })}`);
  say("The long number at the end is the code. Send the code on another way than the file.");
  if (check.tail !== "sealed") say("This chat can still go on, so the check does not notice when its last steps were cut off.");
}

export const exportPage: ChatCommand = {
  name: "export",
  changes: true,
  group: "see",
  needsChat: true,
  words: "[name.html]",
  description: "Save this chat as a page to pass on",
  run: async (words, chat) => write(chat, words)
};
