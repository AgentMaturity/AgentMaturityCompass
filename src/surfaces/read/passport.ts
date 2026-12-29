/** Passport: the newest one that was made here for this agent, checked again now as anybody would check it. */
import { lstatSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { listPassportExportFiles } from "../../passport/passportStore.js";
import { verifyPassportArtifactFile } from "../../passport/passportVerifier.js";
import { workspaceSelfTrust } from "../../trust/trustContext.js";
import { readContainedOrNull } from "../../utils/containedFs.js";
import { sha256Hex } from "../../utils/hash.js";
import { day, type Answer, type Look } from "./look.js";

/** ponytail: the newest five files. A folder with many passports of other agents may hide an older one of this agent. */
const MOST = 5;
/** A passport has less than 1 MB. */
const LARGEST = 4 * 1024 * 1024;
const LABELS = { VERIFIED: "Backed by checked records", INFORMATIONAL: "For information only", UNTRUSTED: "Not to be trusted" } as const;

interface Made { readonly file: string; readonly at: number }
/** The one that the terminal made lies in the folder itself, where an agent can write too. AMC reads it once, only as an ordinary file of a usual size, and checks this copy. */
function fromTerminal(workspace: string, agentId: string, copies: string): Made[] {
  const name = `${agentId}.amcpass`;
  try {
    const bytes = readContainedOrNull(workspace, name, LARGEST);
    if (bytes === null) return [];
    writeFileSync(join(copies, name), bytes, { mode: 0o600, flag: "wx" });
    return [{ file: join(copies, name), at: lstatSync(join(workspace, name)).mtimeMs }];
  } catch { return []; } // a link, a folder, a pipe or something larger is no passport
}

function withCopies<T>(work: (copies: string) => T): T {
  const copies = mkdtempSync(join(tmpdir(), "amc-passport-look-"));
  try { return work(copies); } finally { rmSync(copies, { recursive: true, force: true }); }
}
export const readPassport = (look: Look): Answer => withCopies((copies) => newest(look, copies));

/** The passport that the card shows, as the signed file for somebody else. Null when it does not check out now. */
export const passportFile = (workspace: string, agentId: string): Buffer | null => withCopies((copies) => {
  const last = newestOf(workspace, agentId, copies);
  return last?.found.ok ? readFileSync(last.file) : null;
});

function newestOf(workspace: string, agentId: string, copies: string) {
  const whole = sha256Hex(`AGENT:${agentId}`), files = [...listPassportExportFiles(workspace).map((file): Made => ({ file, at: statSync(file).mtimeMs })), ...fromTerminal(workspace, agentId, copies)].sort((a, b) => b.at - a.at).slice(0, MOST);
  const trust = files.length === 0 ? null : workspaceSelfTrust(workspace);
  for (const { file } of files) {
    // A passport names its agent only by the beginning of a fingerprint.
    const found = trust === null ? null : verifyPassportArtifactFile({ file, workspace, trust }), passport = found?.passport;
    if (found != null && passport != null && passport.scope.type === "AGENT" && whole.startsWith(passport.scope.idHash)) return { file, found, passport };
  }
  return null;
}

function newest({ workspace, agentId, now }: Look, copies: string): Answer {
  const make = { label: "Make a passport", run: "passport", page: "./passport", command: `passport create --scope agent --id ${agentId} --out ${agentId}.amcpass` } as const, check = { label: "Check one that I got", page: "./passport", command: "passport verify <file>" };
  const save = { label: "Save the file", run: "passport-file", page: "./passport" } as const;
  const last = newestOf(workspace, agentId, copies);
  if (last !== null) {
    const { file, found, passport } = last;
    const ended = found.errors.some(({ code }) => code === "PASSPORT_EXPIRED"), back = found.errors.some(({ code }) => code === "PASSPORT_REVOKED");
    const info = passport.status.label === "INFORMATIONAL", good = found.ok && !info;
    const says = found.ok ? `The passport of ${day(passport.generatedTs)} still checks out${info ? ", but it is for information only. It says more when AMC has measured a level" : ". You can give it to somebody else"}.` : ended ? "The newest passport has run out. Make a new one." : back ? "The newest passport was taken back. Make a new one." : "The newest passport does not pass its check. Make a new one.";
    return { state: good ? "good" : "look", brief: good ? "One that checks out" : found.ok ? "For information only" : ended ? "Has run out" : back ? "Was taken back" : "Does not check out", says, at: passport.generatedTs,
      facts: [{ label: "Made", value: day(passport.generatedTs) }, ...(passport.expiresTs === undefined ? [] : [{ label: passport.expiresTs < now ? "Ran out" : "Good until", value: day(passport.expiresTs) }]),
        { label: "Level", value: passport.maturity.overall === null ? "No level yet" : `${passport.maturity.overall.toFixed(1)} of 5` }, { label: "What it says", value: LABELS[passport.status.label] },
        ...(file.startsWith(copies) ? [{ label: "The file in this folder", value: basename(file) }] : [])],
      steps: found.ok ? [save, check, { ...make, label: "Make a new one" }] : [make, check] };
  }
  return { state: "empty", brief: "No passport yet", says: "A passport is one signed file that says what AMC knows about this agent. Others can check it without your folder.", facts: [], steps: [make, check], at: null };
}
