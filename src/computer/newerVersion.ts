import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { z } from "zod";
import { getMode } from "../mode/mode.js";
import { assertWayOut, noWayOut } from "../net/networkFailure.js";
import { isEgressRefusal, residencyFetch } from "../residency/checkEgress.js";
import { settingsOf } from "../settings/settingsStore.js";
import { StepRefusal } from "../studio/localOwner.js";
import { agentMarker } from "../vault/operatorContext.js";
import { amcVersion } from "../version.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { PersonalFile, THIS_COMPUTER, type PersonalFileOptions } from "../you/personalFile.js";

/**
 * Is there a newer AMC? AMC asks one address: when a person presses the button or types `amc update`, and at most once in
 * seven days for a person who chose that (the setting `news.version`). The request says nothing about this computer. The only
 * thing used of the answer is a number with three parts, so a changed answer can at worst name a number that does not exist.
 * AMC installs nothing: it names the way in which this AMC came here.
 */
const RELEASES = "https://github.com/AgentMaturity/AgentMaturityCompass/releases/latest";
const NEWEST = /^https:\/\/github\.com\/AgentMaturity\/AgentMaturityCompass\/releases\/tag\/v(\d{1,5}\.\d{1,5}\.\d{1,5})$/;

export interface NewerVersion {
  readonly here: string;
  readonly newest: string;
  /** False also when this AMC is ahead of the last release. An older one is never offered. */
  readonly newer: boolean;
  /** How to get it here. */
  readonly get: { readonly says: string; readonly run: string | null };
}

/** The newest release is a redirect to its own page, so its number stands in the address and no page is read. */
async function newestRelease(workspace: string): Promise<string> {
  let to: string | null;
  try {
    assertWayOut(RELEASES);
    const answer = await residencyFetch(workspace, "network-tool", RELEASES, { method: "HEAD", headers: { "user-agent": "agent-maturity-compass" }, credentials: "omit", signal: AbortSignal.timeout(10_000) });
    to = answer.headers.get("location");
  } catch (error) {
    if (isEgressRefusal(error)) throw new StepRefusal(403, "RULES_SAY_NO", "The rules of this workspace do not let AMC ask for a newer version. An owner can look on agentmaturity.co instead.");
    const way = noWayOut(error);
    if (way !== null) throw new StepRefusal(409, "NO_ANSWER", way);
    throw new StepRefusal(409, "NO_ANSWER", "AMC got no answer. Look whether this computer is online, and try again.");
  }
  const found = NEWEST.exec(to ?? "")?.[1];
  if (found === undefined) throw new StepRefusal(409, "NO_ANSWER", "AMC could not read the number of the newest version. Try again later.");
  return found;
}

/**
 * The same on a thread of its own, for a program in the terminal. A proxy without an answer holds the thread of a request for
 * minutes, also after its time is up, and the program can end all the same. `waits`: it stays until the answer is there.
 */
export const newestBeside = (workspace: string, waits = true): Promise<string> => new Promise((found, failed) => {
  const thread = new Worker(new URL(import.meta.url), { workerData: { newestFor: workspace } });
  thread.on("message", (number: string) => { thread.unref(); found(number); }).on("error", failed);
  if (!waits) thread.unref();
});
if (!isMainThread && typeof workerData?.newestFor === "string") void newestRelease(workerData.newestFor).then(number => parentPort?.postMessage(number));

/** Three plain numbers. A trial version such as 2.1.0-beta.1 counts as older than 2.1.0. */
function isNewer(there: string, here: string): boolean {
  const [plain = "", trial] = here.split("-", 2), a = there.split(".").map(Number), b = plain.split(".").map(Number);
  if (b.length !== 3 || b.some((part) => !Number.isInteger(part))) return false;
  for (let at = 0; at < 3; at += 1) if (a[at] !== b[at]) return a[at]! > b[at]!;
  return trial !== undefined;
}

export type CameFrom = "app" | "container" | "source" | "clone" | "npm";
export const packageFolder = (): string => fileURLToPath(new URL("../..", import.meta.url));

/** How this AMC came to this computer, read from the folder it runs in. */
export function cameFrom(folder: string): CameFrom {
  const parts = folder.split(sep);
  if (parts.includes("Agent Maturity Compass") || parts.some((part) => part.endsWith(".app"))) return "app";
  if (existsSync("/.dockerenv")) return "container";
  if (parts.includes(".amc-source")) return "source";
  return existsSync(join(folder, ".git")) ? "clone" : "npm";
}

function howToGet(folder = packageFolder(), windows = process.platform === "win32"): NewerVersion["get"] {
  switch (cameFrom(folder)) {
    case "app": return { says: "Get the new app from agentmaturity.co and put it in place of the old one.", run: null };
    case "container": return { says: "AMC runs in a container here. Whoever runs it starts it from the new image.", run: null };
    case "source": return { says: "Type this in a terminal.", run: "curl -fsSL https://agentmaturity.co/install-source.sh | sh" };
    case "clone": return { says: "Type this in the folder with the source of AMC.", run: "git pull && pnpm install --frozen-lockfile && pnpm run build" };
    case "npm": return { says: "Type this in a terminal.", run: windows ? "irm https://agentmaturity.co/install.ps1 | iex" : "curl -fsSL https://agentmaturity.co/install.sh | sh" };
  }
}

/** `ask` stands in for the one request in a trial. */
export async function newerVersion(workspace: string, ask: (workspace: string) => Promise<string> = newestRelease, here = amcVersion): Promise<NewerVersion> {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_PROCESS", "Only a person can let AMC look for a newer version. Type amc update in your own terminal.");
  const newest = await ask(workspace);
  return { here, newest, newer: isNewer(newest, here), get: howToGet() };
}

/* ---- once a week, after a yes ---- */

const DAY = 86_400_000, WEEK = 7 * DAY;
/** `since`: the first start of a chat here with an unanswered question. `said`: the terminal has named the setting. `asked`: the last look. */
const keptSchema = z.strictObject({ type: z.literal("amc.newer-version"), version: z.literal(1), since: z.number(), said: z.boolean(), asked: z.number(), newest: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/).nullable() });
type Kept = Readonly<z.infer<typeof keptSchema>>;
const NOTHING_KEPT: Kept = Object.freeze({ type: "amc.newer-version", version: 1, since: 0, said: false, asked: 0, newest: null });
/** One file for everybody on this computer, because they all have the same AMC: `<AMC home>/state/newer-version/this-computer.json`. */
const file = new PersonalFile<Kept>({ folder: "newer-version", maxBytes: 4_096, schema: keptSchema, nothing: NOTHING_KEPT, refused: why => new Error(why) });
const kept = (): Kept => { const now = file.read(THIS_COMPUTER); return now === "damaged" ? NOTHING_KEPT : now; };
/** Changes the file as its only writer. `change` returns null when there is nothing to do. */
const keep = (workspace: string, change: (now: Kept) => Partial<Kept> | null): boolean => file.locked({ workspace }, home => {
  const now = kept(), more = change(now);
  if (more !== null) file.write(home, THIS_COMPUTER, { ...now, ...more });
  return more !== null;
});

export const looksWeekly = (person: string | null, options: PersonalFileOptions = {}): boolean => settingsOf(person, options).get("news.version") === "weekly";

function known(): NewerVersion | null {
  const { newest } = kept();
  return newest === null ? null : { here: amcVersion, newest, newer: isNewer(newest, amcVersion), get: howToGet() };
}

/**
 * What AMC knows of a newer version, for a person who said yes to the look. It asks at most once in seven days on this
 * computer, whoever wants to know. The day is written first, so two windows never ask twice, and a computer without a way out
 * does not ask again and again. No answer is no error here, because nobody waits for it.
 */
export async function weeklyNewer(workspace: string, person: string | null, ask: (workspace: string) => Promise<string> = newestRelease, now = Date.now()): Promise<NewerVersion | null> {
  if (!looksWeekly(person, { workspace })) return null;
  try {
    if (keep(workspace, ({ asked }) => Math.abs(now - asked) < WEEK ? null : { asked: now })) {
      const newest = await ask(workspace);
      keep(workspace, () => ({ newest }));
    }
  } catch { /* an AI runs AMC now, the rules say no, or no answer came: the number from before still counts */ }
  return known();
}

/** What a chat in the terminal says about versions at its start. After a yes the look runs beside the chat, and its answer comes at the next start. */
export function versionNote(workspace: string, now = Date.now()): readonly string[] {
  const person = terminalPerson(workspace), choice = settingsOf(person, { workspace }).get("news.version");
  if (choice === "weekly") {
    const news = known();
    void weeklyNewer(workspace, person, folder => newestBeside(folder, false));
    return news?.newer ? [`AMC ${news.newest} is out. You have ${news.here}. Type: amc update`] : [];
  }
  if (choice === "never" || person === null) return [];
  let says = false;
  try {
    keep(workspace, ({ since, said }) => {
      if (since === 0) return { since: now }; // not on the first day
      says = !said && now - since > DAY;
      return says ? { said: true } : null;
    });
  } catch { return []; } // an AI runs AMC now
  return says ? ["AMC can look once a week for a newer version. It says nothing about this computer. Type: amc settings set news.version weekly"] : [];
}
