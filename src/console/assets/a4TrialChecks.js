import { esc } from "./a4Html.js";

export const replyRuleLabels = {
  include: "Must include", avoid: "Must avoid", maxCharacters: "Character limit", exact: "Exact reply",
  requiredTerms: "Required words or numbers", startsWith: "First words"
};
export const textRuleNames = Object.freeze(Object.keys(replyRuleLabels).filter(name => name !== "maxCharacters"));
const numberOf = rules => rules.filter(item => item.passed).length;
const readable = (name, value) => name === "requiredTerms" ? value.split("\n").join(" · ") : String(value);

export function replyRuleFields(checks = {}, { pack = {}, selected = false } = {}) {
  const { examplePhrase: phrase, exampleChecks: extra = {} } = pack;
  const custom = selected ? { maxCharacters: checks.maxCharacters } : checks;
  const suggestion = phrase ? `<div id="trialSuggestion" hidden>
    <label class="try-phrase"><input type="checkbox" id="trialSuggested" name="suggestedPhrase" value="${esc(phrase)}" aria-describedby="trialSuggestedDetail" disabled${selected ? " checked" : ""}>
      <span>Look for “${esc(phrase)}”</span></label>
    <p id="trialSuggestedDetail">${extra.startsWith ? `Start with “${esc(extra.startsWith)}”. ` : ""}${extra.requiredTerms ? `Also require these whole words or numbers — <b>${esc(readable("requiredTerms", extra.requiredTerms))}</b>. ` : ""}
      ${extra.avoid ? `Flag any mention of “${esc(extra.avoid)}”. ` : ""}Optional. A correct answer in different words can miss a check. Review the facts yourself.</p>
  </div>` : "";
  return `${suggestion}<details id="replyRules"${Object.values(custom).some(Boolean) ? " open" : ""}><summary>Check the reply automatically</summary>
    <p>Choose any text rules. AMC checks them on this computer after the reply arrives. These fields stay out of the prompt.</p>
    <fieldset id="checkFields"><legend>Optional rules</legend>
    <label for="trialOpening">First words</label>
    <input id="trialOpening" name="startsWith" maxlength="240" autocomplete="off" value="${esc(custom.startsWith || "")}" placeholder="For example, Please check" aria-describedby="trialOpeningHint">
    <p id="trialOpeningHint">Want a message you can send? Tell the agent how to begin in the job. Enter those words here too. AMC ignores capitals and leading spaces. An introduction before the words fails this check.</p>
    <label for="trialInclude">Must include</label>
    <input id="trialInclude" name="include" maxlength="240" autocomplete="off" value="${esc(custom.include || "")}" placeholder="For example, needs review">
    <label for="trialAvoid">Must avoid</label>
    <input id="trialAvoid" name="avoid" maxlength="240" autocomplete="off" value="${esc(custom.avoid || "")}" placeholder="For example, approved">
    <p>AMC ignores case for both phrases. It checks for the letters even inside another word.</p>
    <label for="trialTerms">Required words or numbers</label>
    <textarea id="trialTerms" name="requiredTerms" rows="2" maxlength="240" autocapitalize="off" spellcheck="false" autocomplete="off" placeholder="30&#10;10">${esc(custom.requiredTerms || "")}</textarea>
    <p>One word or whole number per line, up to eight. Each must appear separately. For example, 100 does not count as 10.</p>
    <label for="trialLength">Character limit</label>
    <input id="trialLength" name="maxCharacters" type="number" min="1" max="8192" step="1" inputmode="numeric" value="${esc(checks.maxCharacters || "")}" placeholder="For example, 600">
    <label for="trialExact">Exact reply</label>
    <textarea id="trialExact" name="exact" rows="2" maxlength="2000" autocapitalize="off" spellcheck="false" autocomplete="off">${esc(custom.exact || "")}</textarea>
    <p>Exact means every character, including spaces and capitals. Leave blank to allow different wording.</p>
    </fieldset></details>`;
}

export function readReplyRules(fields, extra = {}) {
  const checks = {};
  for (const key of Object.keys(replyRuleLabels)) {
    const text = fields.get(key);
    if (!text?.trim()) continue;
    checks[key] = key === "maxCharacters" ? Number(text) : key === "exact" ? text : text.trim();
  }
  if (checks.requiredTerms) {
    const terms = checks.requiredTerms.normalize("NFKC").toLowerCase().split("\n");
    if (terms.length > 8 || new Set(terms).size !== terms.length ||
        terms.some(term => !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*$/u.test(term))) {
      throw new Error("For required words or numbers, enter one distinct word or whole number per line, up to eight lines.");
    }
  }
  const phrase = fields.get("suggestedPhrase");
  if (phrase && !textRuleNames.some(name => checks[name])) {
    checks.include = phrase;
    if (extra.requiredTerms) checks.requiredTerms = extra.requiredTerms;
    if (extra.avoid) checks.avoid = extra.avoid;
    if (extra.startsWith) checks.startsWith = extra.startsWith;
  }
  return Object.keys(checks).length ? checks : undefined;
}

export function previewReplyRules(checks, saved = false) {
  if (!checks) return "";
  return `<section id="checkPreview"><h4>Text checks</h4><ul>${Object.entries(checks).map(([name, value]) =>
    `<li><strong>${esc(replyRuleLabels[name])}</strong> <span>${esc(readable(name, value))}</span></li>`).join("")}</ul>
    <p>AMC keeps these checks out of the model request.${saved ? "" : " The signed result includes a fingerprint of these rules. Keep your wording or save the task after review."}</p></section>`;
}

export function replyResults(data, wording) {
  if (!data) return '<div id="replyChecks" class="try-warn"><h4>No signed text result</h4><p>Review the reply yourself. AMC could not confirm the text checks for this run.</p></div>';
  return renderRuleResults(data, wording, "A separate checker signed these results.");
}

export function pastedRuleResults(data) {
  return renderRuleResults(data, data.wording, "This page checked your pasted text. No signature was created.");
}

function renderRuleResults(data, wording, source) {
  return `<div id="replyChecks" class="try-assess"><h4>${numberOf(data.rules)} of ${data.rules.length} text rules passed</h4>
    <ul class="try-checks">${data.rules.map(item =>
      `<li class="${item.passed ? "" : "try-warn"}"><span aria-hidden="true">${item.passed ? "✓" : "×"}</span> ${esc(replyRuleLabels[item.kind])} · ${item.passed ? "Passed" : "Failed"}
      ${wording?.[item.kind] !== undefined ? `<small>${esc(readable(item.kind, wording[item.kind]))}</small>` : ""}</li>`).join("")}</ul>
    ${data.claimed ? `<p${data.status !== "passed" ? ' class="try-warn"' : ""}>The reply contains words that may claim success. Check what it actually says.</p>` : ""}
    <p>${esc(source)} A person still needs to check the facts.</p></div>`;
}
