import { join } from "node:path";
import { openLedger } from "../../ledger/ledger.js";
import { ledgerHeadPosition, type LedgerHeadPosition } from "../../ledger/sealRefusals.js";
import { readCheckpointChain } from "../../time/checkpoint.js";
import { pathExists } from "../../utils/fs.js";
import { loadTrustContext, type TrustContext } from "../../trust/trustContext.js";
import { parseSignedNote } from "../checkpointNote.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { checkpointNoteText, latestAnchorFiles, loadTransparencyConfig, pinnedTransparencyLogs, verifyAnchorReceipt, type TransparencyConfig } from "./anchor.js";

/**
 * T-107: whether a workspace's ledger has a public log anchor, read offline from the stored note and receipt. Nothing is
 * sent and nothing is written to the workspace; without a `trust` argument, loading the AMC home trust records its
 * anti-rollback marks there, as every command that loads that trust does. "unanchored" with reason "not-verified" is a
 * receipt the verifier reports as not anchored under this trust (log or time authority not pinned, no token), the same
 * line `verify-proof` draws, or a receipt under a name transparency.anchors does not hold; "invalid" is a stored anchor
 * that fails a check, and any error. Never "anchored" unless the receipt verifies against a configured log and the ledger
 * still holds the head the anchored checkpoint committed to (`headPosition` of its `eventCount` events).
 */
export type PublicAnchorStatus =
  | { status: "anchored"; sequence: number; log: string; detail: string; headPosition: number; eventCount: number }
  | { status: "unanchored"; reason: "not-configured" | "not-made" | "not-verified"; detail: string }
  | { status: "invalid"; detail: string };

/** Fixed reasons: the detail reaches the Markdown report, which bundles copy, so raw error text (paths, config lines) stays out. */
const UNREADABLE_CONFIG = "the transparency configuration in .amc/amc.config.yaml does not parse";
const UNREADABLE_ANCHOR = "the stored anchor, or the trust it is checked against, cannot be read";

/**
 * A receipt that verifies says the log holds the checkpoint; it says nothing about the ledger beside it. `head` is where
 * the ledger holds the event that checkpoint committed to, or null when it no longer does.
 */
export function anchoredOverLedger(anchor: { sequence: number; log: string; detail: string }, head: Pick<LedgerHeadPosition, "position" | "total"> | null): PublicAnchorStatus {
  return head === null ? { status: "invalid", detail: `the ledger no longer holds the head of anchored checkpoint ${anchor.sequence}` }
    : { status: "anchored", ...anchor, headPosition: head.position, eventCount: head.total };
}

function ledgerHead(workspace: string, eventHash: string): LedgerHeadPosition | null {
  if (!pathExists(join(workspace, ".amc", "evidence.sqlite"))) return null;
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledgerHeadPosition(ledger.db, eventHash); } finally { ledger.close(); }
}

export function publicAnchorStatus(workspace: string, trust?: TrustContext): PublicAnchorStatus {
  let config: TransparencyConfig;
  try { config = loadTransparencyConfig(workspace); } catch { return { status: "invalid", detail: UNREADABLE_CONFIG }; }
  try {
    const stored = latestAnchorFiles(workspace);
    if (stored === null) {
      return config.anchors.length === 0
        ? { status: "unanchored", reason: "not-configured", detail: "no public log is configured (transparency.anchors in .amc/amc.config.yaml); see docs/PUBLIC_ANCHORING.md" }
        : { status: "unanchored", reason: "not-made", detail: `a public log is configured (${config.anchors.map(anchor => anchor.name).join(", ")}), and no checkpoint has been anchored yet` };
    }
    const context = trust ?? loadTrustContext();
    const entry = readCheckpointChain(workspace, context).find(row => row.checkpoint.sequence === stored.sequence);
    if (!entry) return { status: "invalid", detail: `the anchor note names checkpoint ${stored.sequence}, which is not in the verified ledger checkpoint chain` };
    const tree = entry.checkpoint.transparency;
    if (tree?.algorithm !== "rfc9162-sha256" || parseSignedNote(stored.note).text !== checkpointNoteText({ workspaceId: entry.checkpoint.workspaceId,
      sequence: stored.sequence, checkpointSha256: entry.sha256, treeSize: tree.leafCount, rootHash: tree.root })) {
      return { status: "invalid", detail: `the anchor note for checkpoint ${stored.sequence} does not match that verified ledger checkpoint` };
    }
    const configured = config.anchors.find(anchor => anchor.name === stored.name);
    if (!configured) return { status: "unanchored", reason: "not-verified", detail: `the anchor of checkpoint ${stored.sequence} is stored under ${stored.name}, and ${stored.name} is not a public log configured in transparency.anchors` };
    const logs = pinnedTransparencyLogs(context).filter(log => configured.logIds.includes(log.logId));
    const verified = verifyAnchorReceipt(stored.receipt, stored.note, context, logs);
    if (verified.status === "anchored") {
      return anchoredOverLedger({ sequence: stored.sequence, log: stored.name, detail: verified.detail ?? "" }, ledgerHead(workspace, entry.checkpoint.ledger.headEventHash));
    }
    return verified.status === "not-anchored"
      ? { status: "unanchored", reason: "not-verified", detail: `the anchor of checkpoint ${stored.sequence} in ${stored.name} does not verify under this trust: ${verified.detail ?? ""}` }
      : { status: "invalid", detail: verified.detail ?? "the anchor receipt does not verify" };
  } catch {
    return { status: "invalid", detail: UNREADABLE_ANCHOR };
  }
}

/**
 * How far the end of the evidence is proven, for a ledger that agrees with its signed checkpoints. `newest` is the
 * newest signed checkpoint and where the ledger holds its head. A checkpoint is signed with the workspace's own key and
 * kept in the workspace, so only a verified public log anchor is named as a record outside it, and then only up to the
 * anchored head: offline, nobody can say what followed.
 */
export function evidenceEndSentence(anchor: PublicAnchorStatus, newest: { sequence: number; position: number; total: number }): string {
  if (anchor.status !== "anchored") {
    return `Evidence end: no public log anchor verifies here. Signed ledger checkpoint ${newest.sequence} (event ${newest.position} of ${newest.total}) is signed with this workspace's own key `
      + "and kept in this workspace, so it is not an outside record: where the evidence ends is unproven.";
  }
  const later = anchor.eventCount - anchor.headPosition;
  const after = later === 0 ? "The local ledger ends there. The available receipts cannot rule out later events."
    : `The available receipts do not cover the ${later} later event${later === 1 ? "" : "s"}.`;
  return `Evidence end: the newest public log anchor this workspace holds covers signed ledger checkpoint ${anchor.sequence} in ${oneLineText(anchor.log, 256)}, `
    + `up to event ${anchor.headPosition} of ${anchor.eventCount}. ${after} The evidence end remains unproven.`;


}

function publicAnchorStateText(status: PublicAnchorStatus): string {
  if (status.status === "anchored") return `verified, covers checkpoint ${status.sequence} in ${status.log}`;
  if (status.status === "invalid") return `INVALID (${oneLineText(status.detail, 1024)})`;
  return `${status.reason === "not-verified" ? "not verified" : "none"} (unanchored): ${oneLineText(status.detail, 1024)}`;
}

/** One line for verify and the score summaries. "Public log anchor" keeps it apart from the trust-root UNANCHORED. */
export function publicAnchorLine(status: PublicAnchorStatus): string {
  return `Public log anchor: ${publicAnchorStateText(status)}`;
}

/**
 * Every Markdown anchor line starts with this, in the current and earlier wordings. The Markdown file is unsigned and can be
 * forwarded, so its line says who checked and when; signed copies drop any line with this prefix.
 */
const MARKDOWN_ANCHOR_PREFIX = "- Public log anchor, ";

/** The Markdown report's line, worded as this workspace's own check when the report was written; it follows the trust boundary lines. */
export function withPublicAnchorLine(markdown: string, workspace: string): string {
  const line = `${MARKDOWN_ANCHOR_PREFIX}checked by this workspace when this report was written (run amc verify all for the state now): ${publicAnchorStateText(publicAnchorStatus(workspace))}`;
  const lines = markdown.split("\n");
  const at = lines.findIndex(row => row.startsWith("- Trust Boundary Message:"));
  return at < 0 ? `${markdown}\n${line}` : [...lines.slice(0, at + 1), line, ...lines.slice(at + 1)].join("\n");
}

/** The written report without its write-time anchor line, for copies that are signed (evidence bundles, and certificates from them). */
export function withoutPublicAnchorLine(markdown: string): string {
  return markdown.split("\n").filter(row => !row.startsWith(MARKDOWN_ANCHOR_PREFIX)).join("\n");
}

/** Printed by `amc init` while no public log is configured: a pointer only, no network call and no prompt. */
export function publicAnchorInitHint(workspace: string): string[] {
  let configured: boolean;
  try { configured = loadTransparencyConfig(workspace).anchors.length > 0; } catch { configured = false; }
  return configured ? [] : ["  This ledger has no public log anchor. Anchoring is optional: it sends a digest, never content, to a public log, "
    + "and the entry is permanent. Guide: docs/PUBLIC_ANCHORING.md"];
}
