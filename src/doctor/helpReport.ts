import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { join } from "node:path";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { studioLogsDir } from "../studio/studioState.js";
import { amcVersion } from "../version.js";
import type { DoctorCheck } from "./doctorRules.js";
import { runDoctorRules } from "./doctorRules.js";

/** One text for somebody who helps: versions, what the check found and the end of the log. AMC shows it and sends it nowhere. */
const OUT = "[taken out]";
const LINES = 200, LONGEST = 2_000, MOST = 256 * 1024;

/** Each takes out what opens something. Together they rather take out too much. The Mac app does the same in StudioReport.h. */
const RULES: readonly (readonly [RegExp, string])[] = [
  // The start of a key can be missing where the log was cut.
  [/^(?:(?!-----BEGIN )[\s\S])*?-----END [^\n]*/, OUT],
  [/((?:pass(?:word|phrase|wd|code)?|secret|token|key|authorization|cookie|session|credentials?|(?:check|setup|pairing|recovery|sign-in|one-time)[ _-]?codes?)["']?[ \t]*[:=]\s*)[^\s][^\n]*/gi, `$1${OUT}`],
  [/(--?(?:password|passphrase|secret|token|key|code)[ \t]+)[^\n]+/gi, `$1${OUT}`],
  [/((?:start|owner)(?:=|%3d))[^\s]+/gi, `$1${OUT}`],
  [/(\/\/)[^\s/]*@/g, `$1${OUT}@`],
  [/\b(bearer|basic)[ \t]+[^\s]+/gi, `$1 ${OUT}`],
  [/\b(?:sk|pk|rk)[-_][a-z0-9_-]{8,}/gi, OUT],
  [/[^\s@<>"'(]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})+/gi, OUT],
  // Long runs of letters and digits: keys, codes and fingerprints without a name in front.
  [/(?<![a-z0-9])(?=[a-z]*[0-9])(?=[0-9]*[a-z])[a-z0-9]{20,}/gi, OUT],
  [/(?<![a-z0-9_-])(?=[a-z_-]*[0-9])(?=[0-9_-]*[a-z])[a-z0-9_-]{32,}/gi, OUT]
];

function homes(): string[] {
  const home = homedir();
  try { return [...new Set([realpathSync(home), home])]; } catch { return [home]; }
}

/** The text without keys, passwords, sign-in links, addresses of persons and the name of the home folder. */
export function withoutSecrets(text: string): string {
  // Colours would split a key in two, so they go first.
  let clean = text.replace(/\u001b\[[0-9;?]*[a-z]/gi, "").split("\n").map((line) => line.length > LONGEST ? `${line.slice(0, LONGEST)} [cut]` : line).join("\n");
  for (const home of homes()) if (home.length > 1) clean = clean.replaceAll(home, "~");
  clean = redactSecrets(clean, () => OUT).redacted;
  for (const [pattern, words] of RULES) clean = clean.replace(pattern, words);
  // Nothing in a log may steer the terminal in which somebody reads it.
  return clean.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

/** The end of the log, from a whole line on: half a line has lost the name in front of a password. Null when there is none. */
function logEnd(workspace: string): string | null {
  let file: number;
  // A link in place of the log would put some other file into the report.
  try { file = openSync(join(studioLogsDir(workspace), "studio.log"), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); } catch { return null; }
  try {
    const about = fstatSync(file);
    if (!about.isFile()) return null;
    const from = Math.max(0, about.size - MOST), bytes = Buffer.alloc(about.size - from), text = bytes.subarray(0, readSync(file, bytes, 0, bytes.length, from)).toString("utf8");
    return from === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally { closeSync(file); }
}

const row = ({ status, id, message }: DoctorCheck): string => `${status} ${id}: ${withoutSecrets(message)}`;

export async function helpReport(workspace: string, now = new Date()): Promise<string> {
  const { checks } = await runDoctorRules(workspace), needs = checks.filter(({ status }) => status === "FAIL" || status === "WARN");
  const log = withoutSecrets(logEnd(workspace) ?? "").trimEnd();
  return [`Report about AMC, ${now.toISOString().slice(0, 16).replace("T", " ")} UTC`, "",
    `AMC: ${amcVersion}`, `Node.js: ${process.versions.node}`, `System: ${platform()} ${release()} ${arch()}`, "",
    `Rows of the check: ${checks.length}. To look at: ${needs.length}.`, ...needs.map(row), "",
    ...log ? [`The end of the log (at most ${LINES} lines):`, ...log.split("\n").slice(-LINES)] : ["There is no log."], ""].join("\n");
}
