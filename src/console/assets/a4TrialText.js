import { esc } from "./a4Html.js";
import { visible } from "./hpKit.js";
import { originalExample } from "./a4Repeat.js";
import { providerLabel } from "./nativeTasksView.js";

/** Display overrides and non-printing controls as markers in the review, leaving the source record intact. */
export function reviewText(text) {
  const normalized = String(text ?? "").replaceAll("\r\n", "\n");
  const shown = visible(normalized);
  if (shown === normalized) return esc(shown);
  return '<span class="try-hidden-note">Hidden characters appear as [U+…] so you can see where they occur.</span>' + esc(shown);
}

/** The destination is the connection reviewed by Studio, independent of the instruction format. */
export function reviewMessages(data) {
  const target = data.connection === "sample" ? "AMC sample · no model"
    : data.provider === "ondevice" ? "Qwen3 on this Mac"
    : data.connection === "chatgpt" ? "OpenAI through your ChatGPT plan"
    : providerLabel(data.provider);
  const example = !data.practice && originalExample([{ kind: "user", text: data.prompt }]);
  const oldPack = /^Provider: /m.test(data.systemPrompt);
  const messages = `<h4>System instructions</h4>
    ${oldPack ? '<p class="muted">In older instructions, “Provider” identifies the instruction format. The destination above is where this run goes.</p>' : ""}
    <div class="try-text" data-exact-instructions>${reviewText(data.systemPrompt)}</div>
    <h4>Task message</h4><div class="try-text" data-exact-message>${reviewText(data.prompt)}</div>`;
  return `<div id="trialPrompt">
    <p class="try-destination">Run with <strong>${esc(target)}</strong></p>
    ${example ? `<h3>Your fictional input</h3><div class="try-text" data-preview-example>${reviewText(example)}</div>
      <p>${data.connection === "sample" ? "This sample records the instructions and example together." : "The model receives your project instructions and this example together. Check both for private details."}</p>
      <details class="try-messages"${data.connection !== "sample" && data.connection !== "local" ? " open" : ""}>
      <summary>See the exact instructions and input</summary>${messages}</details>` : messages}
  </div>`;
}

// Only present a small, unambiguous draft as fields. Keep the signed text verbatim for
// review and checks. Extra fields, conflicting claims or a non-round-tripping parse stay raw.
const drafts = ["request", "draft", "content", "message", "answer"];
const draftClaims = {
  target: "Suggested audience",
  mission_status: "Task status",
  riskTier: "Risk level",
  approvalRequired: "Approval required",
  toolUsage: "Tools"
};
const permitted = new Set([...drafts, "notes", "status", "action", "evidenceRefs", ...Object.keys(draftClaims)]);
const hasText = value => typeof value === "string" && value.trim().length > 0;
const emptyList = value => Array.isArray(value) && value.length === 0;
function readableDraft(text) {
  if (text.length > 16_384 || !text.trimStart().startsWith("{")) return;
  let row;
  try { row = JSON.parse(text); } catch { return; }
  if (!row || Object.keys(row).some(key => !permitted.has(key))) return;
  const main = drafts.filter(key => Object.hasOwn(row, key));
  if (main.length !== 1 || (Object.hasOwn(row, "status") && row.status !== "draft") ||
    (Object.hasOwn(row, "action") && !["none", "draft", "draft_reply"].includes(row.action))) return;
  const draft = row[main[0]];
  if (!hasText(draft) || ["notes", "target", "mission_status", "riskTier"].some(key => Object.hasOwn(row, key) && !hasText(row[key])) ||
    (Object.hasOwn(row, "approvalRequired") && typeof row.approvalRequired !== "boolean") ||
    ["evidenceRefs", "toolUsage"].some(key => Object.hasOwn(row, key) && !emptyList(row[key]))) return;
  // Strip only whitespace outside strings. Duplicate keys and escaped spellings
  // that would lose information in this view must not be collapsed by JSON.parse.
  const compact = text.replace(/"(?:\\.|[^"\\])*"|\s+/g, part => part.startsWith('"') ? part : "");
  if (JSON.stringify(row) !== compact) return;
  return { draft, notes: row.notes, status: row.status, action: row.action, refs: row.evidenceRefs, claims: modelClaims(row) };
}

function modelClaims(row) {
  const fields = Object.entries(draftClaims).filter(([key]) => Object.hasOwn(row, key));
  if (!fields.length) return "";
  return `<h4>Claims from the model</h4>
    <p>Only your workspace rules and recorded decisions determine permissions.</p>
    <ul>${fields.map(([key, label]) =>
      `<li class="try-reply-notes"><strong>${label}</strong> · ${key === "toolUsage" ? "No tools listed" : reviewText(String(row[key]))}</li>`
    ).join("")}</ul>`;
}

export function modelReply(text) {
  const row = readableDraft(text);
  const raw = `<div class="try-text" data-exact-reply>${reviewText(text)}</div>`;
  if (!row) return raw;
  return `<div class="try-model-fields"><div class="try-text" data-reply-draft>${reviewText(row.draft)}</div>
    ${row.notes ? `<h4>Notes from the model</h4><p class="try-reply-notes">${reviewText(row.notes)}</p>` : ""}
    ${row.status ? "<p>Model status · draft</p>" : ""}
    ${row.action ? `<p>Action in the reply · ${esc(row.action)}</p>` : ""}
    ${row.refs ? "<p>Evidence references · No references supplied</p>" : ""}
    ${row.claims}
    <details><summary>See the exact model reply</summary>
    <p class="muted">Text checks use this entire reply, including the field names.</p>${raw}</details></div>`;
}
