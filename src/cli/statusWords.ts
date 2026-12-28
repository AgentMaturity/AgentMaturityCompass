/**
 * The words of `amc status` for what the checks of AMC say. The checks answer with codes and short reasons, because
 * pages and scripts read those. Here each one is a sentence for a person. One without a sentence here is shown too, so
 * that nothing is hidden.
 */
import { relative } from "node:path";
import type { checkNotaryTrust } from "../trust/trustConfig.js";

/** The files that AMC signs, by the name of the check (src/studio/signatures.ts) or the start of the code (GET /readyz). */
const FILES: Readonly<Record<string, string>> = {
  gateway: "The settings for the way to the AI companies", "action-policy": "The file that says what an AI may do",
  tools: "The list of tools an AI may use", fleet: "The settings for all agents", agent: "The settings of the agent",
  "compliance-maps": "The lists of standards that AMC compares your records with",
  TRUST_CONFIG: "The file that says whose signature counts", OPS_POLICY: "The settings for storage and backups",
  FORECAST_POLICY: "The settings for forecasts", BENCH_POLICY: "The settings for benchmarks", AUDIT_POLICY: "The settings for audits",
  AUDIT_MAP: "The list of what an audit asks for", VALUE_POLICY: "The settings for value reports",
  PASSPORT_POLICY: "The settings for agent passports", CANON: "The list of areas that AMC scores",
  DIAGNOSTIC_BANK: "The list of questions behind a score", CGX_POLICY: "The settings for the context graph",
  MECHANIC_TARGETS: "The levels you want to reach", MECHANIC_PROFILES: "The sets of levels to choose from",
  MECHANIC_TUNING: "The settings for plans to improve", PROMPT_POLICY: "The settings for the instructions of agents",
  ASSURANCE_POLICY: "The settings for the safety tests"
};

/** The other codes of GET /readyz and of the check of a notary. */
const CODES: Readonly<Record<string, string>> = {
  VAULT_LOCKED_FOR_BLOB_ENCRYPTION: "The signing keys are locked, so AMC cannot encrypt what it saves",
  WORKSPACE_NOT_WRITABLE: "AMC cannot write in this folder", LEDGER_DB_UNREACHABLE: "AMC cannot open its records",
  DISK_SPACE_LOW: "Too little space is free on the disk", DISK_SPACE_CHECK_FAILED: "AMC could not find out how much space is free on the disk",
  TRANSPARENCY_SEAL_INVALID: "The list of everything that was signed does not check out",
  MERKLE_ROOT_INVALID: "The checksum over the list of everything that was signed does not check out",
  PLUGIN_INTEGRITY_BROKEN: "A plugin does not check out", PROMPT_PACK_INVALID: "The instructions for an agent do not check out",
  ASSURANCE_EVIDENCE_UNVERIFIABLE: "AMC cannot check the records of the safety tests",
  ASSURANCE_INSUFFICIENT_EVIDENCE: "The last safety test has no result that counts",
  ASSURANCE_THRESHOLD_BREACH: "The last safety test found more than your settings allow",
  ASSURANCE_CERT_INVALID: "The certificate of the safety tests does not check out",
  ASSURANCE_READY_CHECK_FAILED: "AMC could not check the settings for the safety tests",
  AUDIT_READY_CHECK_FAILED: "AMC could not check the settings for audits", VALUE_READY_CHECK_FAILED: "AMC could not check the settings for value reports",
  PASSPORT_READY_CHECK_FAILED: "AMC could not check the settings for agent passports", TRUST_CHECK_FAILED: "AMC could not check who signs",
  NOTARY_UNREACHABLE: "The notary does not answer", NOTARY_PUBKEY_UNAVAILABLE: "The notary does not show its key",
  NOTARY_PUBKEY_PARSE_FAILED: "AMC cannot read the key of the notary", NOTARY_KEY_MISMATCH: "The notary uses another key than this folder expects",
  NOTARY_ATTESTATION_UNAVAILABLE: "The notary does not say how it keeps its key",
  NOTARY_ATTESTATION_INVALID: "What the notary says about its key does not check out",
  NOTARY_ATTESTATION_FINGERPRINT_MISMATCH: "The notary speaks about another key than this folder expects",
  NOTARY_ATTESTATION_LEVEL_INSUFFICIENT: "This folder asks for a key in hardware, and the notary has none",
  NOTARY_ATTESTATION_CLOCK_SKEW: "What the notary says is too old, or a clock is wrong"
};

/** Why a signature does not count. What a pattern catches is a detail for whoever repairs the file, so it is shown too. */
const WHY: readonly (readonly [RegExp, string])[] = [
  [/^invalid [^:]*signature[^:]*(?:: (.+))?$/s, "AMC cannot read the signature"],
  [/ unreadable(?: \((.+)\))?$/, "AMC cannot read the file"], [/ schema invalid(?:: (.+))?$/s, "The file has a form that AMC does not know"],
  [/signature missing$/, "The file is not signed"], [/missing$/, "The file is missing"],
  [/digest mismatch$/, "The file was changed after it was signed"], [/^signature verif/, "The signature does not check out"]
];

function notInOrder(file: string, reason: string | null): string {
  const found = WHY.map(([pattern, words]) => ({ words, match: pattern.exec(reason ?? "") })).find(({ match }) => match !== null);
  const why = found ? `${found.words}${found.match?.[1] ? ` (${found.match[1].replace(/^\w*Error: /, "")})` : ""}`
    : reason || "AMC could not confirm its signature";
  return `${file}: not in order. ${why}`;
}

/** What a signed file is, where it is, and whether its signature counts. */
export function signatureLine(workspace: string, row: { readonly kind: string; readonly path: string; readonly valid: boolean; readonly reason: string | null }): string {
  const file = `${FILES[row.kind] ?? row.kind} (${relative(workspace, row.path)})`;
  return row.valid ? `${file}: the signature checks out` : notInOrder(file, row.reason);
}

/** Reasons in words, each one once. Two checks can find the same thing. */
export function reasonLines(reasons: readonly string[]): string[] {
  return [...new Set(reasons.map((reason) => {
    const [code = "", ...rest] = reason.split(":"), detail = rest.join(":").trim(), file = FILES[code.replace(/_UNTRUSTED$/, "")];
    if (code.endsWith("_UNTRUSTED") && file) return `  - ${notInOrder(file, detail)}`;
    // A code that is new here reads as words: DISK_IS_SLOW becomes "Disk is slow".
    const words = CODES[code] ?? code.replace(/^([A-Z])([A-Z0-9_]+)$/, (_, first: string, others: string) => first + others.toLowerCase().replaceAll("_", " "));
    return `  - ${words}${detail && ` (${detail})`}`;
  }))];
}

type Notary = Awaited<ReturnType<typeof checkNotaryTrust>>;
const KEPT = { SOFTWARE: "in software", HARDWARE: "in hardware" } as const;
const SAID_BY: Readonly<Record<NonNullable<Notary["attestationBasis"]>, string>> = {
  configured: "its settings say so", "provider-metadata": "the service that holds the key says so", "provider-reported": "the program that signs says so"
};

/** What a notary says about itself, next to what this folder expects from it. */
export function notaryLines(notary: Omit<Notary, "mode">): string[] {
  return [
    `The notary answers: ${notary.notaryReachable ? "yes" : "no"}`,
    `The key of the notary: this folder expects ${notary.pinnedFingerprint ?? "none"}, the notary shows ${notary.currentFingerprint ?? "none"}`,
    (notary.attestationLevel ? `The notary keeps its key ${KEPT[notary.attestationLevel]}${notary.attestationBasis ? ` (${SAID_BY[notary.attestationBasis]})` : ""}. ` : "")
      + `This folder ${notary.requiredAttestationLevel === "HARDWARE" ? "asks for a key in hardware" : "accepts a key in software or in hardware"}`,
    ...(notary.lastAttestationTs ? [`The notary said this at ${new Date(notary.lastAttestationTs).toLocaleString("sv-SE")}`] : []),
    ...(notary.reasons.length > 0 ? ["Not in order with the notary:", ...reasonLines(notary.reasons)] : [])
  ];
}
