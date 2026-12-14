import { esc } from "./a4View.js";

const labels = {
  include: "Must include", avoid: "Must avoid", maxCharacters: "Character limit", exact: "Exact reply"
};
const numberOf = rules => rules.filter(item => item.passed).length;

export function replyRuleFields(checks = {}, phrase, selected = false) {
  const custom = selected ? { ...checks, include: "" } : checks;
  const suggestion = phrase ? `<div id="trialSuggestion" hidden>
    <label class="try-phrase"><input type="checkbox" id="trialSuggested" name="suggestedPhrase" value="${esc(phrase)}" disabled${selected ? " checked" : ""}>
      <span>Look for “${esc(phrase)}”</span></label>
    <p>Optional. AMC checks the wording after the reply arrives. You check the facts.</p>
  </div>` : "";
  return `${suggestion}<details id="replyRules"${Object.values(custom).some(Boolean) ? " open" : ""}><summary>Check the reply automatically</summary>
    <p>Choose any text rules. AMC checks them on this computer after the reply arrives. These fields stay out of the prompt.</p>
    <fieldset id="checkFields"><legend>Optional rules</legend>
    <label for="trialInclude">Must include</label>
    <input id="trialInclude" name="include" maxlength="240" autocomplete="off" value="${esc(custom.include || "")}" placeholder="For example, needs review">
    <label for="trialAvoid">Must avoid</label>
    <input id="trialAvoid" name="avoid" maxlength="240" autocomplete="off" value="${esc(checks.avoid || "")}" placeholder="For example, approved">
    <p>AMC ignores case for both phrases. It checks for the letters even inside another word.</p>
    <label for="trialLength">Character limit</label>
    <input id="trialLength" name="maxCharacters" type="number" min="1" max="8192" step="1" inputmode="numeric" value="${esc(checks.maxCharacters || "")}" placeholder="For example, 600">
    <label for="trialExact">Exact reply</label>
    <textarea id="trialExact" name="exact" rows="2" maxlength="2000" autocapitalize="off" spellcheck="false" autocomplete="off">${esc(checks.exact || "")}</textarea>
    <p>Exact means every character, including spaces and capitals. Leave blank to allow different wording.</p>
    </fieldset></details>`;
}

export function readReplyRules(fields) {
  const checks = {};
  for (const key of Object.keys(labels)) {
    const text = fields.get(key);
    if (!text?.trim()) continue;
    checks[key] = key === "maxCharacters" ? Number(text) : key === "exact" ? text : text.trim();
  }
  const phrase = fields.get("suggestedPhrase");
  if (phrase && !checks.include && !checks.avoid && !checks.exact) checks.include = phrase;
  return Object.keys(checks).length ? checks : undefined;
}

export function previewReplyRules(checks, saved = false) {
  if (!checks) return "";
  return `<section id="checkPreview"><h4>Text checks</h4><ul>${Object.entries(checks).map(([name, value]) =>
    `<li><strong>${esc(labels[name])}</strong> <span>${esc(String(value))}</span></li>`).join("")}</ul>
    <p>AMC keeps these checks out of the model request.${saved ? "" : " The signed result includes a fingerprint of these rules. Keep your wording or save the task after review."}</p></section>`;
}

export function replyResults(data, wording) {
  if (!data) return '<div id="replyChecks" class="try-warn"><h4>No signed text result</h4><p>Review the reply yourself. AMC could not confirm the text checks for this run.</p></div>';
  return `<div id="replyChecks" class="try-assess"><h4>${numberOf(data.rules)} of ${data.rules.length} text rules passed</h4>
    <ul class="try-checks">${data.rules.map(item =>
      `<li class="${item.passed ? "" : "try-warn"}"><span aria-hidden="true">${item.passed ? "✓" : "×"}</span> ${esc(labels[item.kind])} · ${item.passed ? "Passed" : "Failed"}
      ${wording?.[item.kind] !== undefined ? `<small>${esc(String(wording[item.kind]))}</small>` : ""}</li>`).join("")}</ul>
    ${data.claimed ? `<p${data.status !== "passed" ? ' class="try-warn"' : ""}>The reply contains words that may claim success. Check what it actually says.</p>` : ""}
    <p>A separate checker signed these results. A person still needs to check the facts.</p></div>`;
}
