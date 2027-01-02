import { editorActive } from "./a4Send.js";
import { checkedReplyFile, saveFile } from "./a4Drafts.js";

const el = id => document.getElementById(id);

// Prepare the chosen file before the caller rechecks that the same result is still open.
export async function evidenceDownload(record, privateText) {
  const suffix = record.runCode.slice(-12) + ".json";
  if (privateText) {
    try {
      const { replyEvidenceBytes } = await import("./a4LocalChecks.js");
      const bytes = await replyEvidenceBytes(record, privateText.reply, privateText.checks);
      return { bytes, name: "AMC-private-" + suffix };
    } catch {
      throw new Error("AMC could not match the displayed reply and checks. Save the signed evidence on its own.");
    }
  }
  return { bytes: JSON.stringify(record.manifest, null, 2) + "\n", name: "AMC-run-" + suffix };
}

export function trialDownloads(isBusy) {
  // Reconstruct the checks from this review only when they match the signed digest.
  async function prepareRuleFile(panel, checks, expected, runCode) {
    const section = panel.querySelector("[data-rule-export]");
    if (!section) return;
    section.hidden = !checks;
    const button = section.querySelector("button"), hint = section.querySelector("small");
    button.onclick = null;
    button.hidden = true;
    if (!checks) return;
    hint.textContent = "No signed text checks are available to save. Try saving the evidence again.";
    if (!expected) return;
    const current = () => editorActive() && panel.isConnected && !panel.hidden && panel.querySelector("textarea")?.value === runCode;
    try {
      const { replyRuleFile, exactReplyBytes } = await import("./a4LocalChecks.js");
      const bytes = await exactReplyBytes(new TextDecoder().decode(replyRuleFile(checks)), expected);
      if (!current()) return;
      if (!bytes) {
        hint.textContent = "Studio could not match these rules to the signed record. Keep the record and check the reply yourself.";
        return;
      }
      button.onclick = () => {
        if (!isBusy() && current()) saveFile(bytes, "AMC-checks-" + runCode.slice(-12) + ".json", "application/json");
      };
      hint.textContent = "This file includes your rules and any exact answer. Read it before sharing.";
      button.hidden = false;
    } catch {
      if (current()) hint.textContent = "Studio could not save these rules. Hidden control characters, including text direction marks, cannot go in the checks file.";
    }
  }
  const displayedReplies = new WeakMap();
  // Only the reply displayed for this result can become a separate download.
  async function prepareReplyFile(button, expected, runCode) {
    button.hidden = true;
    button.onclick = null;
    const bytes = await checkedReplyFile(displayedReplies.get(button), expected);
    if (!editorActive() || button !== el("trialReplyFile")) return;
    el("trialReplyHint").textContent = bytes ? "Includes the entire reply. Check the text before sharing it."
      : "Studio could not match the displayed reply to the record. Some text may be hidden. Keep the signed record.";
    if (!bytes) return;
    button.hidden = false;
    button.onclick = () => {
      if (editorActive() && !isBusy() && button === el("trialReplyFile") && !el("trialEvidence").hidden)
        saveFile(bytes, "AMC-reply-" + runCode.slice(-12) + ".txt", "text/plain;charset=utf-8");
    };
  }
  return { displayedReplies, prepareRuleFile, prepareReplyFile };
}
