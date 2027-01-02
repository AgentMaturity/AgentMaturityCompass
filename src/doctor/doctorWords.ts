import type { DoctorCheck } from "./doctorRules.js";

/**
 * What the check found, for a person who has never seen AMC's inside: a sentence, and the one command that helps.
 * `amc doctor` prints these first and the page This computer shows them. The technical rows stay below, word for word.
 */
export interface DoctorNeed {
  readonly id: string;
  /** True when AMC cannot work, or refuses work, until this is put right. */
  readonly serious: boolean;
  readonly says: string;
  /** The command to type. Null when a person has to read `more` first. */
  readonly run: string | null;
  /** The row of the check, in its own words. */
  readonly more: string;
}

interface Words { readonly says: string; readonly run?: string | null }

const SIGNED = "is not signed, or somebody changed it after it was signed. AMC refuses what it decides until you have looked at the file and signed it.";
const FILES: Readonly<Record<string, string>> = {
  "sig-action-policy": "The file that says what an AI may do", "sig-amc-config": "The main settings file", "sig-tools": "The list of tools an AI may use",
  "sig-budgets": "The file with the spending limits", "sig-approval-policy": "The file that says what needs a yes from a person",
  "sig-adapters": "The list of AI programs", "sig-trust": "The file that says whose signature counts"
};

const WORDS: Readonly<Record<string, Words>> = {
  "node-version": { says: "Node.js on this computer is too old for AMC. Install version 22.", run: null },
  "native-modules": { says: "The part of AMC that stores records does not fit the Node.js on this computer. This happens after Node.js was updated." },
  "amc-home-permissions": { says: "Other people on this computer can open the folder with your AMC keys. AMC does not start until only you can." },
  "amc-gitignore": { says: "Files with secrets could end up in your Git history.", run: null },
  "amc-secret-files": { says: "Other people on this computer can open a file with secrets of this workspace.", run: "amc doctor-fix" },
  "studio-admin-token": { says: "The short-lived pass that AMC uses to start does not check out, or others can read it.", run: "amc studio rotate-admin-token" },
  "monitor-key-pin": { says: "Nobody has confirmed yet that the key which signs your records is the right one. Chats work. AMC makes no files for an auditor until you confirm it once.", run: "amc trust pin-monitor" },
  "monitor-key-ended": { says: "Your yes for the keys on this computer ended after one year. AMC starts no chat until you renew it.", run: "amc trust pin-monitor" },
  "workspace-initialized": { says: "AMC is not set up in this folder yet.", run: "amc" },
  vault: { says: "AMC is locked, so it cannot sign anything. Start AMC and type its passphrase.", run: "amc up" },
  "runtime-firewall-policy": { says: "The rules for the tools of an AI are not switched on or do not check out, so AMC refuses those tools.", run: "amc firewall status" },
  "workspace-record-heads": { says: "A list of records is not complete, or AMC cannot tell whether it is. Look at it before you rely on it.", run: null },
  "incident-detectors": { says: "The watch for problems stopped with an error. A problem may be missing from the list.", run: "amc verify" },
  "action-policy-run-integrity-waiver": { says: "An owner lowered how well a run has to be recorded before an AI may act. Check that this is still wanted.", run: null },
  "action-policy-parse": { says: "AMC cannot read the file that says what an AI may do, so it refuses everything in it.", run: null },
  "control-review-overdue": { says: "A rule has passed the date on which somebody wanted to look at it again.", run: null },
  "gateway-config": { says: "The settings for the way to the AI companies are missing or damaged, so agents reach no AI.", run: "amc gateway init" },
  "toolhub-denylist": { says: "AMC's own folder is not protected from the tools of an AI.", run: "amc tools verify" },
  "mcp-inventory": { says: "AMC could not read the whole list of outside tools.", run: "amc mcp list" },
  "agent-folders": { says: "AMC cannot open the folder with your agents.", run: null },
  "notary-health": { says: "The separate signing service does not answer or does not check out.", run: "amc notary status" },
  "notary-sign-smoke": { says: "The separate signing service did not sign a trial text.", run: "amc notary status" }
};

/** A command that stands alone after "Run: ". Anything with more words around it is read, not copied. */
const alone = (hint: string | undefined): string | null => /^Run: ((?:amc|chmod|npm) [^,;()]+)$/.exec(hint ?? "")?.[1]?.trim() ?? null;

function wordsFor({ id, message }: DoctorCheck): Words {
  const file = FILES[id];
  if (file) return { says: `${file} ${SIGNED}`, run: id === "sig-amc-config" ? "amc verify --sign-config" : "amc fix-signatures" };
  if (id.startsWith("key-history-")) return { says: "A list of older signing keys does not check out. New signatures still work, older records may not verify.", run: null };
  if (id.startsWith("agent-rules-")) return { says: "The rules of an agent do not check out, so nothing runs for it.", run: null };
  if (id.startsWith("hook-release-")) return { says: "An AI program was updated, and AMC has not been tried with this version of it." };
  if (id.startsWith("route-")) return { says: `Agents cannot reach ${id.slice("route-/".length)} through AMC. This only matters if you use it.`, run: null };
  // A check without words here speaks for itself, so that a new one is never hidden.
  return WORDS[id] ?? { says: message };
}

/** Everything that needs a look, the serious ones first. */
export function doctorNeeds(checks: readonly DoctorCheck[]): DoctorNeed[] {
  return checks.filter(({ status }) => status === "FAIL" || status === "WARN").map((check): DoctorNeed => {
    const { says, run } = wordsFor(check);
    return { id: check.id, serious: check.status === "FAIL", says, run: run === undefined ? alone(check.fixHint) : run, more: [check.message, check.fixHint].filter(Boolean).join(". ") };
  }).sort((a, b) => Number(b.serious) - Number(a.serious));
}
