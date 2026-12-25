import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import { getMode } from "../mode/mode.js";
import { assertWayOut, noWayOut } from "../net/networkFailure.js";
import { isEgressRefusal, residencyFetch } from "../residency/checkEgress.js";
import { StepRefusal } from "../studio/localOwner.js";
import { agentMarker } from "../vault/operatorContext.js";
import { amcVersion } from "../version.js";

/**
 * Is there a newer AMC? AMC asks one address, and only after a person pressed the button or typed `amc update`. The request
 * says nothing about this computer. The only thing used of the answer is a number with three parts, so a changed answer can
 * at worst name a number that does not exist. AMC installs nothing: it names the way in which this AMC came here.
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
