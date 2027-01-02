/**
 * The tool programs that did not start in a chat. Each question opens its chat again, and waiting 30 seconds for the same
 * broken program every time would make the chat useless. So the rest of that chat goes without it, until a try works.
 *
 * `<AMC home>/state/mcp-use/not-started.json`, outside the project. It only leaves out, and gives no right: a damaged or
 * closed file means that each program is tried again.
 */
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";

const FOLDER = "state/mcp-use", FILE = `${FOLDER}/not-started.json`, MOST = 200;
/** One program in one chat. `server` is the fingerprint of its settings, so a changed program is tried again. */
const listSchema = z.array(z.strictObject({ chat: z.string().min(1).max(200), server: z.string().regex(/^[a-f0-9]{64}$/) })).max(MOST);
type NotStarted = z.infer<typeof listSchema>;

function read(home: string): NotStarted {
  try { return listSchema.parse(JSON.parse(String(readContainedOrNull(home, FILE, 128 * 1024) ?? "[]"))); } catch { return []; }
}
function keep(home: string, list: NotStarted): void {
  // ponytail: no lock. Two windows at once can lose an entry, and then that program is tried once more.
  try { ensureContainedDir(home, FOLDER); writeContained(home, FILE, JSON.stringify(list.slice(-MOST)), 0o600); } catch { /* it is tried again with the next question */ }
}

/** The programs that did not start in this chat, by the fingerprint of their settings. */
export const notStartedIn = (chat: string, home = resolveAmcHome()): ReadonlySet<string> => new Set(read(home).filter(one => one.chat === chat).map(({ server }) => server));

export function noteNotStarted(chat: string, servers: readonly string[], home = resolveAmcHome()): void {
  if (servers.length === 0) return;
  keep(home, [...read(home).filter(one => one.chat !== chat || !servers.includes(one.server)), ...servers.map(server => ({ chat, server }))]);
}

/** It works again: every chat takes it with its next question. */
export function forgetNotStarted(server: string, home = resolveAmcHome()): void {
  const list = read(home), left = list.filter(one => one.server !== server);
  if (left.length < list.length) keep(home, left);
}
