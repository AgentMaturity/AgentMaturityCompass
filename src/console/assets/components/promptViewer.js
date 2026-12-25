import { recordRows } from "../pageKit.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderPromptViewer(params) {
  const systemText = typeof params.systemText === "string" ? params.systemText : "";
  const allowlists = params.allowlists && typeof params.allowlists === "object" ? params.allowlists : {};
  const recurrence = params.recurrence && typeof params.recurrence === "object" ? params.recurrence : {};
  const lines = [
    `<h3 class="tool-subhead">Provider Prompt (${escapeHtml(params.provider || "generic")})</h3>`,
    `<pre aria-label="Provider prompt text" style="max-height:240px;overflow:auto;white-space:pre-wrap">${escapeHtml(systemText)}</pre>`,
    `<h3 class="tool-subhead">What the agent may use</h3>`,
    recordRows(allowlists),
    `<h3 class="tool-subhead">When the pack is rebuilt</h3>`,
    recordRows(recurrence)
  ];
  return lines.join("");
}

