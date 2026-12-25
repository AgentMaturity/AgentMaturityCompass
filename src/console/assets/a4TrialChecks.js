import { esc } from "./a4Html.js";

export const replyRuleLabels = {
  include: "Must include", avoid: "Must avoid", maxCharacters: "Character limit", exact: "Exact reply",
  requiredTerms: "Required words or numbers", startsWith: "First words"
};
export const textRuleNames = Object.freeze(Object.keys(replyRuleLabels).filter(name => name !== "maxCharacters"));
const numberOf = rules => rules.filter(item => item.passed).length;
// A literal separator can itself be part of a forbidden phrase. Keep each entry distinct in all three views.
export function ruleText(name, value, tag) {
  if (name === "avoid") return `<ol class="try-phrases">${value.split("\n").map(item => `<li><bdi>${esc(item)}</bdi></li>`).join("")}</ol>`;
  const text = name === "requiredTerms" ? value.split("\n").join(" · ") : String(value);
  return `<${tag}>${esc(text)}</${tag}>`;
}

// The suggestion and a rule preview say what the phrase is when the Must avoid list holds the line “evh:”. A pair says it
// once for both drafts (a4Drafts.js). Result lists do not repeat it.
export const prefixNote = avoid => avoid?.split("\n").includes("evh:") ? " AMC supplied no evidence IDs for these examples. “evh:” is the prefix AMC uses for one." : "";

export const originalReplyRules = pack => ({ include: pack.examplePhrase, ...pack.exampleChecks });

export function replySuggestion({ checks: extra, changed }, selected = false) {
  const phrase = extra.include;
  return `<label class="try-phrase"><input type="checkbox" id="trialSuggested" data-changed="${changed}" name="suggestedPhrase" value="${esc(phrase)}" aria-describedby="trialSuggestedDetail" disabled${selected ? " checked" : ""}>
      <span>Look for “${esc(phrase)}”</span></label>
    <div id="trialSuggestedDetail">${extra.startsWith ? `Start with “${esc(extra.startsWith)}”. ` : ""}${extra.requiredTerms ? `Also require these whole words or numbers — ${ruleText("requiredTerms", extra.requiredTerms, "b")}. ` : ""}
      ${extra.avoid ? `Flag the reply if it contains any phrase in this list.${ruleText("avoid", extra.avoid)}${prefixNote(extra.avoid)}` : ""}
      Optional. A correct answer in different words can miss a check. Review the facts yourself.</div>`;
}

export function replyRuleFields(checks = {}, { pack = {}, selected = false, choice } = {}) {
  const custom = selected ? { maxCharacters: checks.maxCharacters } : checks;
  const offer = choice || { checks: originalReplyRules(pack), changed: false };
  const suggestion = offer.checks.include
    ? `<div id="trialSuggestion" hidden>${replySuggestion(offer, selected)}</div>` : "";
  return `${suggestion}<details id="replyRules"${Object.values(custom).some(Boolean) ? " open" : ""}><summary>Check the reply automatically</summary>
    <p>Choose any text rules. AMC checks them on this computer after the reply arrives. These fields stay out of the prompt.</p>
    ${replyRuleInputs(custom)}</details>`;
}

export function replyRuleInputs(custom = {}, prefix = "", label = "Optional rules") {
  return `<fieldset id="${prefix}checkFields"><legend>${esc(label)}</legend>
    <label for="${prefix}trialOpening">First words</label>
    <input id="${prefix}trialOpening" name="${prefix}startsWith" maxlength="240" autocomplete="off" value="${esc(custom.startsWith || "")}" placeholder="For example, Please check" aria-describedby="${prefix}trialOpeningHint">
    <p id="${prefix}trialOpeningHint">Want a message you can send? Tell the agent how to begin in the job. Enter those words here too. AMC ignores capitals and leading spaces. An introduction before the words fails this check.</p>
    <label for="${prefix}trialInclude">Must include</label>
    <input id="${prefix}trialInclude" name="${prefix}include" maxlength="240" autocomplete="off" value="${esc(custom.include || "")}" placeholder="For example, needs review">
    <label for="${prefix}trialAvoid">Must avoid</label>
    <textarea id="${prefix}trialAvoid" name="${prefix}avoid" rows="2" maxlength="240" autocapitalize="off" autocomplete="off" aria-describedby="${prefix}trialAvoidHint" placeholder="approved&#10;sent">${esc(custom.avoid || "")}</textarea>
    <p id="${prefix}trialAvoidHint">One phrase per line, up to eight. Any match fails this check. Both phrase checks ignore capitals and can match part of a word.</p>
    <label for="${prefix}trialTerms">Required words or numbers</label>
    <textarea id="${prefix}trialTerms" name="${prefix}requiredTerms" rows="2" maxlength="240" autocapitalize="off" spellcheck="false" autocomplete="off" placeholder="30&#10;10">${esc(custom.requiredTerms || "")}</textarea>
    <p>One word or whole number per line, up to eight. Each must appear separately. For example, 100 does not count as 10.</p>
    <label for="${prefix}trialLength">Character limit</label>
    <input id="${prefix}trialLength" name="${prefix}maxCharacters" type="number" min="1" max="8192" step="1" inputmode="numeric" value="${esc(custom.maxCharacters || "")}" placeholder="For example, 600">
    <label for="${prefix}trialExact">Exact reply</label>
    <textarea id="${prefix}trialExact" name="${prefix}exact" rows="2" maxlength="2000" autocapitalize="off" spellcheck="false" autocomplete="off">${esc(custom.exact || "")}</textarea>
    <p>Exact means every character, including spaces and capitals. Leave blank to allow different wording. For an offline copy, leave out hidden control characters such as text direction marks.</p>
    </fieldset>`;
}

export function readReplyRules(fields, extra = {}, prefix = "") {
  const checks = {};
  for (const key of Object.keys(replyRuleLabels)) {
    const text = fields.get(prefix + key);
    if (!text?.trim()) continue;
    checks[key] = key === "maxCharacters" ? Number(text) : key === "exact" ? text : text.trim();
  }
  if (checks.avoid) {
    const lines = checks.avoid.split(/\r?\n/u).map(line => line.trim());
    if (checks.avoid.length > 240 || lines.length > 8 ||
        new Set(lines.map(line => line.normalize("NFKC").toLowerCase())).size !== lines.length ||
        lines.some(line => !line || /[\p{Cc}\p{Cf}]/u.test(line))) {
      throw new Error("For Must avoid, enter one distinct phrase per line, up to eight lines.");
    }
    checks.avoid = lines.join("\n");
  }
  if (checks.requiredTerms) {
    const terms = checks.requiredTerms.normalize("NFKC").toLowerCase().split("\n");
    if (terms.length > 8 || new Set(terms).size !== terms.length ||
        terms.some(term => !/^[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*$/u.test(term))) {
      throw new Error("For required words or numbers, enter one distinct word or whole number per line, up to eight lines.");
    }
  }
  const phrase = fields.get(prefix + "suggestedPhrase");
  if (phrase && !textRuleNames.some(name => checks[name])) {
    checks.include = phrase;
    if (extra.requiredTerms) checks.requiredTerms = extra.requiredTerms;
    if (extra.avoid) checks.avoid = extra.avoid;
    if (extra.startsWith) checks.startsWith = extra.startsWith;
  }
  return Object.keys(checks).length ? checks : undefined;
}

export function previewReplyRules(checks, saved = false, draft = "") {
  if (!checks) return "";
  return `<section id="checkPreview${draft}"><h4>Text checks</h4><ul>${Object.entries(checks).map(([name, value]) =>
    `<li><strong>${esc(replyRuleLabels[name])}</strong> ${ruleText(name, value, "span")}</li>`).join("")}</ul>
    ${!draft && prefixNote(checks.avoid) ? `<p>${prefixNote(checks.avoid).trim()}</p>` : ""}
    ${checks.exact ? "<p>Before you run, check your exact wording. Hidden control characters prevent a checks file from being saved.</p>" : ""}
    ${draft ? "" : `<p>AMC keeps these checks out of the model request.${saved ? "" : " The signed result includes a fingerprint of these rules. Keep your wording or save the task after review."}</p>`}</section>`;
}

export function sampleNotice(provider) {
  return provider === "stub" ? "<p><strong>Free sample · No AI model ran.</strong></p>" : "";
}

export function replyResults(data, wording, draft = "", provider = "") {
  if (!data) return `<div id="replyChecks${draft}" class="try-warn"><h4>No signed text result</h4>${sampleNotice(provider)}<p>Review the reply yourself. AMC could not confirm the text checks for this run.</p></div>`;
  return renderRuleResults(data, wording, "A separate checker signed these results.", draft, provider);
}

export function pastedRuleResults(data) {
  return renderRuleResults(data, data.wording, "This page checked your pasted text. No signature was created.");
}

function renderRuleResults(data, wording, source, draft = "", provider = "") {
  return `<div id="replyChecks${draft}" class="try-assess"><h4>${numberOf(data.rules)} of ${data.rules.length} text rules passed</h4>${sampleNotice(provider)}
    <ul class="try-checks">${data.rules.map(item =>
      `<li class="${item.passed ? "" : "try-warn"}"><span aria-hidden="true">${item.passed ? "✓" : "×"}</span> ${esc(replyRuleLabels[item.kind])} · ${item.passed ? "Passed" : "Failed"}
      ${wording?.[item.kind] !== undefined ? ruleText(item.kind, wording[item.kind], "small") : ""}</li>`).join("")}</ul>
    ${data.claimed ? `<p${data.status !== "passed" ? ' class="try-warn"' : ""}>The reply contains words that may claim success. Check what it actually says.</p>` : ""}
    <p>${esc(source)} A person still needs to check the facts.</p></div>`;
}
