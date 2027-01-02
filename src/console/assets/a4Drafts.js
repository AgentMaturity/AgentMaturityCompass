import { desktopCheckLink, desktopPreview, esc, expandedRunIds, runTag } from "./a4Html.js";
import { recordWarning } from "./a4RecordHint.js";
import { idWarning } from "./a4InputIds.js";
import { sentenceWarning } from "./a4SentenceHint.js";
import { originalReplyRules, prefixNote, previewReplyRules, readReplyRules, replyResults, replyRuleInputs, replyRuleLabels, sampleNotice } from "./a4TrialChecks.js";
import { providerLabel } from "./nativeTasksView.js";

export const projectControls = data => data.controls ? `<p id="trialControls"><strong>Project settings</strong><br>${esc(data.controls.riskTier)} risk · ${esc(data.controls.governance)} review${data.controls.markets ? " · " + esc(data.controls.markets) : ""}</p>` : "";

// Exact previous job text only. The same pack, unchanged success check, boundary and input are still required.
const previousJobs = Object.freeze({
  "material-to-machines": ["Check each fan for a receipt and warranty date. List only the missing items."],
  "ubiquity-to-utility": ["Report how much electricity use rose or fell between the two months."],
  "os-sustainable-outcomes": ["Summarize an operations meeting for the project lead."],
  "skills-training": ["Write two short sentences. Start with “Bring” and copy the items the learner must bring in order. Start the other sentence with “Provided” and list the items the course supplies."],
  "sip-to-sanitation": ["Read the water sampling schedule. Name only the sample with no date. Say what is missing in one sentence. Omit dated samples and questions."],
  "digital-health-record": ["Write one short request. Start with “Please review” and copy the full record ID as written, including the word Record. Ask about the missing consent reference. Leave out other records and any conclusion about consent.",
    "Write one short request. Start with “Please review” followed by the full record ID missing a consent reference. Say what is missing. Leave out other records and any conclusion about consent."],
  "clinical-trials": ["Read the register. Name only the certificate with no date. Include the word “Certificate” and the ID. Say the date is missing. Leave out other certificates and questions."],
  "circular-economy": ["Subtract spending from the budget. Say how far the unused budget is above or below the savings claim. Can you confirm the savings? Use “unconfirmed” if the figures are not enough."],
  "higher-education": ["Which two classes start together in the same room? Copy just those two class names and IDs, including the words “lab” or “seminar”. Add their room, day and time as written. Answer in one sentence.",
    "Report the scheduling conflict in one sentence. Include only the two classes that share a room, day and start time. Copy both class names and IDs, their room, day and shared time."],
  "privacy-security-mobility": ["Which field directly names the rider? Set it aside. Name the other two fields. Explain whether this pair could identify someone. If the answer is unknown, say so and name the missing information."],
  "freight-3pl-warehouse": ["Draft a short update for the delayed parcel only. Keep any unconfirmed dates open."],
  "petition-to-law": ["Write two sentences. State the stages of the proposal on record. Then say which stages are missing from the record. Use the word “recorded” and leave the outcome open.", "Write two sentences about the proposal. First say if it was filed or reviewed, using the stages on record. Then say which stages are missing from the record, including whether a vote is recorded. Leave the outcome open."],
  "citizen-services": ["Write two short sentences about the desk. Copy the weekday time range exactly, with no extra letters or punctuation inside it. Then report what the notice says about holidays."],
  "public-private-collaboration": ["Write two sentences. Start with “Please supply” and ask for the date of the undated review by its full ID. Copy the sentence about the award word for word. Leave out the dated review."],
  "clinical-lifecycle": ["List the documents that still need a staff signature."],
  "digital-citizens-rights": ["Ask the sender one question. Start with “Please tell us” and end with a question mark. Include the request ID. Use “office” or “topic” to name only the missing detail. Omit the date and reference number.",
    "Write one question to the sender. Start with “Please tell us” and ask for the missing detail. Use the request ID. Omit the date and reference number."],
  "dance-of-democracy": ["Write the scheduled day and time of the public meeting. If the notice gives no venue, say explicitly that the venue is missing."]
});

const originalLimits = (pack, draft) => draft.check === pack.check && draft.never === pack.never;

// Restore a prior starter only when its saved instructions still match.
export function startingInput(pack, draft) {
  if (draft.job === pack.task) return pack.example;
  return Object.hasOwn(previousJobs, pack.id) && previousJobs[pack.id].includes(draft.job) &&
    originalLimits(pack, draft) ? pack.example : "";
}

// Review hints belong to the original job and fictional facts. User edits take precedence.
export function changedExample(pack, draft, first) {
  if (pack?.alternative && first === pack.example && startingInput(pack, draft) === first &&
      originalLimits(pack, draft)) return pack.alternative;
}

/** Only untouched pack examples carry a wording suggestion. Switching also needs the original brief. */
export function exampleChoice(pack, draft, input) {
  if (!pack?.examplePhrase) return;
  const alternative = changedExample(pack, draft, pack.example);
  if (input === pack.example)
    return { changed: false, next: alternative?.example, checks: originalReplyRules(pack) };
  if (alternative && input === alternative.example && pack.alternativeChecks)
    return { changed: true, next: pack.example, checks: pack.alternativeChecks };
}

/** A saved success check belongs to the project. A second example has its own, separate reading guide. */
export function inputGuide(starter, recordedInput) {
  const pack = starter?.pack, draft = starter?.draft;
  if (!pack?.alternative || draft?.check !== pack.check || recordedInput === pack.example) return;
  const next = changedExample(pack, draft, pack.example);
  if (next && recordedInput === next.example)
    return { title: "Second example guide", text: next.check };
  return recordedInput
    ? { title: "Check this input", text: "You changed the example. Compare the answer with the facts you gave." }
    : { unavailable: true, title: "Example check unavailable", text: "Check the full task record before assessing the reply." };
}

function suggestedChecks(pack, draft, first, second) {
  const other = changedExample(pack, draft, first);
  if (other && second === other.example && pack.alternativeChecks)
    return [originalReplyRules(pack), pack.alternativeChecks];
}

const prefix = index => "draft" + (index + 1) + "-";
const draftFields = [0, 1];
const hasOwnChecks = form => draftFields.some(i => Object.keys(replyRuleLabels).some(name =>
  form.elements.namedItem(prefix(i) + name)?.value.trim()));

function offered(form, pack, draft) {
  if (!form || form.querySelector("#trialPair")?.disabled !== false || hasOwnChecks(form)) return;
  return suggestedChecks(pack, draft, form.elements.namedItem("Example").value, form.elements.namedItem("second").value);
}

export function updateDraftChecks(form, pack, draft) {
  const option = form?.elements.namedItem("draftSuggested");
  if (!option) return;
  const checks = offered(form, pack, draft);
  form.querySelector("#draftChecksOffer").hidden = option.disabled = !checks;
  if (!checks) option.checked = false;
  form.querySelector("#editDraftChecks").hidden = !option.checked;
}

export function editDraftChecks(form, pack, draft) {
  const checks = offered(form, pack, draft);
  if (!checks || !form.elements.namedItem("draftSuggested").checked) return;
  for (const [i, rules] of checks.entries()) {
    for (const [key, value] of Object.entries(rules)) form.elements.namedItem(prefix(i) + key).value = value;
  }
  form.querySelector("#draftOwnRules").open = true;
  updateDraftChecks(form, pack, draft);
  form.elements.namedItem(prefix(0) + "include").focus();
}

export function readDraftChecks(fields, pack, draft) {
  if (fields.has("draftSuggested")) {
    const checks = suggestedChecks(pack, draft, fields.get("Example"), fields.get("second"));
    if (!checks) throw new Error("The examples changed. Check both inputs again.");
    return { suggested: true, checks };
  }
  const checks = draftFields.map(i => {
    try { return readReplyRules(fields, {}, prefix(i)); }
    catch (error) { throw new Error("Draft " + (i + 1) + " — " + error.message); }
  });
  return { suggested: false, checks };
}

function draftChecks(pair) {
  const custom = pair?.suggested ? [] : pair?.checks || [];
  return `<div id="draftChecksOffer" hidden>
    <label class="try-both"><input type="checkbox" name="draftSuggested" disabled${pair?.suggested ? " checked" : ""}> Use the pack’s checks for both drafts</label>
    <p>Compare the words and numbers in each reply with its own example. You can review the rules before the run.</p>
    <button type="button" id="editDraftChecks" data-trial="edit-draft-checks" class="secondary" hidden>Edit these checks</button></div>
    <details id="draftOwnRules"${custom.some(Boolean) ? " open" : ""}><summary>Set your own text checks</summary>
      <p>Add rules to either draft. Your rules replace the pack’s checks. Leave all fields blank to skip these checks.</p>
      ${draftFields.map(i => replyRuleInputs(custom[i], prefix(i), "Draft " + (i + 1) + " checks")).join("")}
    </details>`;
}

export function secondExample(pair, draftZip = false) {
  return `<fieldset id="trialPair" hidden disabled><legend>Second draft</legend>
    <p>Try the same job with two different inputs. AMC puts one example in each request.</p>
    <button type="button" id="trialAlternative" data-trial="use-alternative" class="secondary" hidden>Use changed facts</button>
    <label for="trialSecond">Second fictional input</label>
    <textarea name="second" id="trialSecond" rows="4" maxlength="6000" required>${esc(pair?.example || "")}</textarea>
    ${draftChecks(pair)}
    ${draftZip ? `<label class="try-both"><input type="checkbox" name="combine"${pair?.combine ? " checked" : ""}> Offer to save both replies together</label>
      <p class="muted">Review both replies before saving a ZIP. If a text rule fails, or a reply may contain an AMC evidence ID, the drafts stay separate. Combining files needs Git 2.38 or newer on a Mac or Linux computer. You can always copy the replies.</p>`
      : "<p>Save each draft as a text file. This computer can’t combine drafts into a ZIP.</p>"}
  </fieldset>`;
}

const button = (label, action, secondary = false) => `<button type="button" data-trial="${action}"${secondary ? ' class="secondary"' : ""}>${label}</button>`;
function columns(rows, content, after = () => "") {
  const expanded = expandedRunIds(rows);
  return `<div class="try-columns">${rows.map((row, i) => `<section><h3>Draft ${i + 1}</h3>
    ${runTag(row, expanded.has(row.taskId))}<div class="try-text" dir="auto">${esc(content(row, i))}</div>${after(row, i)}</section>`).join("")}</div>`;
}

export function reviewPair(data, inputs) {
  const codex = data.provider === "codex";
  const model = codex ? "AMC will send two requests to OpenAI using the current Codex sign-in and your ChatGPT plan allowance. Check your account before you send. Keep it signed in until both drafts finish. AMC cannot tell if the account changes."
    : data.provider === "stub" ? "Sample replies only. No AI model will run."
    : "AMC will send each example once to " + (data.provider === "ondevice" ? "Qwen3 4B on this Mac." : data.model + " through your local server.");
  const destination = codex ? "Codex · ChatGPT plan" : data.provider === "stub" ? "Free sample" : data.provider === "ondevice" ? "Built into this Mac" : providerLabel(data.provider);
  return `<div class="try-note"><h3>${esc(destination)}</h3><p>${esc(model)}</p>${projectControls(data)}
    ${data.connection === "local" && data.provider !== "ondevice" ? "<p>Check where your local server processes data. It may forward or log these examples.</p>" : ""}
    ${codex ? `<p>AMC checks the first record before sending the second example. Each request includes the job and one example. Codex chooses its model and can add context. AMC supplies no tools and rejects reported tool use.
      AMC cannot see what Codex does upstream or confirm which model it used.</p>`
      : "<p>Each request can only return text. It cannot use tools, contact anyone or read the other reply.</p>"}</div>
    ${columns(inputs, row => row.example, (row, i) => previewReplyRules(row.checks, false, i + 1))}
    ${inputs.some(row => row.checks) ? `<p>AMC keeps the checks out of both requests. Each checked reply gets a signed result. If a rule fails, you can still save each draft separately. Check the facts yourself.${prefixNote(inputs.map(row => row.checks?.avoid ?? "").join("\n"))}</p>` : ""}
    <p>AMC records both requests and replies in this workspace. Use fictional details only.</p>
    <p>${data.level === "review-merge" ? "You have 30 minutes from the start to save both replies together. You can also keep them separate." : "You chose to keep the replies separate."}</p>
    <details><summary>See the full instructions and file names</summary>
      <p>Shared instructions</p><div class="try-text">${esc(data.children[0].systemPrompt)}</div>
      ${data.children.map(child => `<h3>${esc(child.file)}</h3><div class="try-text">${esc(child.prompt)}</div>`).join("")}
    </details><div class="try-actions">${button("Edit examples", "back", true)}${button(codex ? "Send both to Codex" : "Make two drafts", "pair-run")}</div>`;
}

export function pairMessage(result) {
  if (result.state === "working") return `<p role="status">AMC is waiting for both drafts and checking their signed records. Keep this page open.</p>
    <div class="try-actions">${button("Check again", "pair-check")}</div>`;
  const reason = result.reason === "MERGE_CONFLICT"
    ? "Both replies have the same file name. AMC stopped before one could replace the other."
    : "AMC could not finish both drafts. Check the connection and look under Previous runs before trying again.";
  return `<p>${reason} Nothing was combined.</p><div class="try-actions">${button("Back to setup", "again")}</div>`;
}

export function ruleDownload(label = "Save text checks") {
  return `<div data-rule-export hidden>
    <button type="button" class="secondary">${esc(label)}</button>
    <small>Optional. This separate file contains the checks you chose, including any exact answer. Read it before sharing.</small>
  </div>`;
}

export function pairResult(result, request, receipt, pack, draft) {
  const next = changedExample(pack, draft, request.drafts[0].example);
  const guide = next && request.drafts[1].example === next.example
    ? `<details class="try-note"><summary>What should change?</summary>
      <p>Check each reply against its own example. Studio does not add these notes to the model instructions.</p>
      <ol><li>${esc(pack.check)}</li><li>${esc(next.check)}</li></ol></details>` : "";
  // A sample repeats the owner's input. Only a model reply can hold an invented reference.
  const warnings = result.children.map(row => request.provider === "stub" ? "" : recordWarning(row.text, true));
  const flagged = warnings.some(Boolean);
  const separate = result.state === "separate" || flagged;
  const missed = result.children.some(row => row.check?.status === "did-not-pass");
  // One line says why there is no combined file, also when both reasons hold.
  const held = missed && flagged ? "A text rule failed and a reply may contain an AMC evidence ID. AMC kept the drafts separate. See the highlighted rules and the note under that reply."
    : missed ? "A text rule failed. AMC kept the drafts separate. See the highlighted rules below."
    : flagged ? "A reply may contain an AMC evidence ID. AMC kept the drafts separate. See the note under that reply." : "";
  const intro = request.provider === "stub" ? "These are sample replies." : request.provider === "codex"
    ? "AMC checked both records. Codex chose the model for each request. The model names and upstream actions are unknown."
    : "AMC checked which replies were recorded.";
  return `<p>${intro} Read each reply against its own input. Only a person can decide whether to use it.</p>
    ${held ? `<p role="status" class="try-warn">${held}</p>` : ""}
    ${guide}${columns(result.children, row => row.text, (row, i) => warnings[i] +
      (request.provider === "stub" ? "" : idWarning(request.drafts[i].example, row.text) + sentenceWarning(pack, draft.job, row.text)) +
      (request.drafts[i].checks ? replyResults(row.check, request.drafts[i].checks, i + 1, request.provider) : ""))}
    <details><summary>Compare the inputs</summary>${columns(request.drafts, row => row.example)}</details>
    <details><summary>See the records</summary>
    <p>Shared task <code>${esc(result.parentTaskId)}</code></p>
    <p>Save the draft if you need the reply itself. It is plain text. The signed evidence leaves out your prompt and the reply text.</p>
    ${result.children.map((row, i) => `<section class="try-export"><h3>Draft ${i + 1}</h3>${sampleNotice(request.provider)}
      <div class="try-actions">${button("Save draft " + (i + 1) + " as text", "pair-text-" + i, true)}
      ${button("Save evidence for draft " + (i + 1), "pair-proof-" + i, true)}</div>
      ${desktopPreview() ? `<div class="try-actions">${button("Save draft " + (i + 1) + " with evidence", "pair-private-" + i, true)}</div>
        <small>One private file with the reply, signed record and any text checks. It can include details from your input.</small>` : ""}
      <div id="pairProof${i}" hidden>
        ${row.check ? ruleDownload("Save checks for draft " + (i + 1)) : ""}
        <label for="pairCode${i}">Check code for draft ${i + 1}</label>
        <textarea id="pairCode${i}" rows="3" readonly spellcheck="false" autocomplete="off"></textarea>
        ${desktopPreview() ? button("Copy code for draft " + (i + 1), "draft-code-" + i, true) : ""}
      </div>
      <p>${esc(row.file)} · Reply SHA-256 <code>${esc(row.replySha256)}</code></p></section>`).join("")}
    <p>Keep each code separate from its evidence file. Use a trusted channel to give the code to a reviewer.</p>
    ${desktopPreview() ? `<p>Save both files and codes before leaving. ${desktopCheckLink()} in AMC to review each reply.</p>` : ""}
    <a href="./assets/check-evidence.html" download="Check AMC evidence.html">Download offline checker</a></details>
    ${receipt ? `<p role="status">Both files are ready. Save AMC-drafts.zip to keep them.</p><details><summary>Check the ZIP</summary>
      <p>SHA-256 <code>${esc(receipt.archiveSha256)}</code></p><p>Record <code>${esc(receipt.eventId)}</code></p></details>`
      : `<p>${separate ? "These drafts stay separate. You can copy either reply." : "Save both replies as draft-one.txt and draft-two.txt in a single ZIP. Nothing is published."}</p>`}
    <div class="try-actions">${receipt || separate ? button("Try another example", "again", true) : button("Keep replies separate", "pair-keep", true)}
    ${receipt ? button("Save ZIP again", "pair-save") : separate ? "" : button("Combine and save both", "pair-combine")}</div>`;
}

export function saveFile(bytes, name, type) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(new Blob([bytes], { type }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

export async function checkedReplyFile(text, expected) {
  try {
    const { exactReplyBytes } = await import("./a4LocalChecks.js");
    return await exactReplyBytes(text, expected);
  } catch { return; }
}

export async function saveReplyText(text, expected, name) {
  const bytes = await checkedReplyFile(text, expected);
  if (!bytes) throw new Error("This reply cannot be saved as an exact plain text file. Keep the signed record.");
  saveFile(bytes, name, "text/plain;charset=utf-8");
}

export async function savePair(receipt) {
  const bytes = Uint8Array.from(atob(receipt.archive), c => c.charCodeAt(0));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, b => b.toString(16).padStart(2, "0")).join("") !== receipt.archiveSha256)
    throw new Error("The ZIP did not match the record. Keep the replies separate and check the record.");
  saveFile(bytes, "AMC-drafts.zip", "application/zip");
}
