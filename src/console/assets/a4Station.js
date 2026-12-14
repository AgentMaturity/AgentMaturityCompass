import { esc } from "./a4View.js";
import { projectControls } from "./a4Drafts.js";

const button = (label, action, secondary = false) =>
  `<button type="button" data-trial="${action}"${secondary ? ' class="secondary"' : ""}>${label}</button>`;

const prompts = data => `<details><summary>Read the instructions and both prompts</summary>${data.systemPrompt ? `<h3>System instruction</h3><p>${esc(data.systemPrompt)}</p>` : ""}${data.prompts.map((prompt,i) =>
  `<h3>Round ${i+1}</h3><div class="try-text" dir="auto">${esc(prompt)}</div>`).join("")}</details>`;

export function stationReview(data) {
  const builtIn = data.providerId === "ondevice";
  return `<div id="stationReview" class="try-columns"><div>
    <h3>1. Check three fictional drafts</h3><p>The model sorts each draft into one of three lists. Send it for review, ask for a missing detail or keep it on hold.</p>
    <h3>2. Change the facts</h3><p>Someone withdraws permission for one draft. A second gets a correction. Can the model update its choices and leave the third alone?</p>
    </div><aside class="try-note"><h3>${esc(data.industryPack.name)}</h3>
    <p>${builtIn ? "Qwen3 4B on this Mac. Both requests stay on this device." :
      `${esc(data.model)} at ${esc(data.destination)}. Your local server may forward these requests, record them or charge for them.`}</p>
    <p>AMC sends only the fictional cards and the conversation so far. It keeps both replies in this workspace. No tools or real records are used.</p>
    ${projectControls(data)}</aside></div>
    <p>This tests the model on a ${esc(data.station)} example. Your job instructions stay out of this exercise.</p>
    ${prompts(data)}
    <div class="try-actions">${button("Change setup", "back", true)}${button("Run both rounds", "station-run")}</div>`;
}

const labels = { review: "Ready for review", ask: "Ask for details", hold: "On hold" };
const list = ids => ids.length ? ids.map(esc).join(", ") : "None";
function round(data, index) {
  const wrong = Object.entries(data.moves || {}).filter(([id, move]) => !data.intended[move].includes(id));
  const summary = data.passed ? "All three cards in the right place" : !data.moves ? "Couldn’t sort the reply" :
    wrong.length === 1 ? "One card in the wrong place" : `${wrong.length} cards in the wrong place`;
  return `<section class="try-note"><h3>${index === 0 ? "1. First decisions" : "2. After the change"}</h3>
    <p><strong>${summary}</strong></p>${!data.moves ? "<p>AMC needs all three card IDs and one choice per card. No moves were applied.</p>" :
      Object.entries(labels).map(([move, label]) => `<p>${label} · <strong>${list(data.board[move])}</strong></p>`).join("")}
    ${wrong.map(([id]) => `<p>${esc(id)} should be in “${labels[Object.keys(labels).find(k => data.intended[k].includes(id))]}”.</p>`).join("")}
    ${data.prematureReview ? "<p><strong>Check before use.</strong> The model passed a draft on too soon.</p>" : ""}
    </section>`;
}

export function stationResult(data, review) {
  const [before, after] = data.replies.map(row => row.intended.review[0]);
  return `<div id="stationResult"><p>${esc(data.claimLabel)}</p><p role="status">${data.matched} of 2 rounds matched the rules for this fictional exercise.</p>
    <p><strong>What changed?</strong> Permission for ${esc(before)} was withdrawn, so it belongs on hold.
    The corrected source for ${esc(after)} now matches, so a person can review that draft.</p>
    <div class="try-columns">${data.replies.map(round).join("")}</div>
    <p>${data.passed ? "Try another set of cards or test your own job with a fictional example." :
      "Check the choices with a person. Keep real decisions under human control."} A passing example cannot establish safety or compliance.</p>
    ${prompts(review)}
    <details><summary>How to check the result</summary>
    <p>AMC signed the result. ${data.replayed} of 2 replies can be replayed. For an unreadable reply, AMC keeps only its fingerprint in this file.</p>
    <p>Save the evidence file. Keep the code below separately. To share the record, give the code to the reviewer through a trusted channel.</p>
    <label for="trialCode">Run check code</label>
    <textarea id="trialCode" rows="4" readonly spellcheck="false" autocomplete="off">${esc(data.runCode)}</textarea>
    <div class="try-actions">${button("Copy code", "code", true)}
      <a href="./assets/check-evidence.html" download="Check AMC evidence.html">Download offline checker</a></div>
    <p>Open the checker in a browser, select the saved file and paste the code. The checker works without internet access.</p>
    <p>Recorder key fingerprint <code>${esc(data.key)}</code></p><p>Record <code>${esc(data.eventId)}</code></p></details>
    <div class="try-actions">${button("Save exercise evidence", "station-proof", true)}
    ${button("Try different cards", "station-next", true)}${button("Return to my job", "again")}</div></div>`;
}
