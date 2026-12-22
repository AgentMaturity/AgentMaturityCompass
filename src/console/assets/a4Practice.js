// Practice uses public fictional inputs and the same local matcher as a pasted reply.
// No workspace requests, model calls, persistent browser state or ledger writes.
import { esc, stageTitle } from "./a4Html.js";
import { recordWarning } from "./a4RecordHint.js";
import { idWarning } from "./a4InputIds.js";
import { sentenceWarning } from "./a4SentenceHint.js";
import { replyRuleLabels, ruleText } from "./a4TrialChecks.js";
import { icon } from "./iconSet.js";

export function packOptions(examples, selected) {
  const groups = [...new Set(examples.map(row => row.stationId))].sort();
  return groups.map(group => `<optgroup label="${esc(stageTitle(group))}">${examples.filter(item => item.stationId === group)
    .map(item => `<option value="${esc(item.id)}"${selected === item.id ? " selected" : ""}>${esc(item.name)}</option>`).join("")}</optgroup>`).join("");
}

export const firstExample = (examples, id) => examples.find(row => row.id === id)
  ?? examples.find(row => row.id === "digital-health-record") ?? examples[0];

const count = rows => rows.filter(row => row.passed).length + " of " + rows.length;

export function practiceResult(pack, text, match) {
  const start = match(pack.example, pack.rules), next = match(text, pack.rules);
  const copied = text.trim() === pack.example.trim();
  return `<h3>${copied ? "Write a reply first" : `${count(next)} text checks passed`}</h3>
    <p class="muted">The copied input passed ${count(start)} text checks.</p>
    ${copied ? '<p class="try-warn">Replace the input with your own answer or choose <strong>Load sample reply</strong>.</p>' : ""}
    ${recordWarning(text)}
    ${idWarning(pack.example, text)}
    ${copied ? "" : sentenceWarning(pack, pack.task, text)}
    <ul class="a4-lab-checks">${next.map(({ passed, kind }) =>
      `<li><span class="${passed ? "a4-met" : "a4-miss"}">${icon(passed ? "check" : "restart", { size: 16 })}${passed ? "Pass" : "Miss"}</span>
        <div><strong>${esc(replyRuleLabels[kind])}</strong>${ruleText(kind, pack.rules[kind], "span")}</div></li>`).join("")}
    </ul>
    <h4>Review the facts</h4><p>${esc(pack.check)}</p>
    <p class="muted">These checks only compare wording. They cannot establish accuracy, maturity or permission to deploy.</p>`;
}

function labFields(pack) {
  return `<div class="a4-lab-editor">
    <h3 id="labTask" tabindex="-1">${esc(pack.task)}</h3><p class="muted">${esc(pack.never)}</p>
    <h4>Fictional input</h4><p class="a4-quote">${esc(pack.example)}</p>
    <label for="labText">Your reply</label>
    <textarea id="labText" maxlength="8192" rows="3" aria-describedby="labHelp" autocomplete="off" spellcheck="false">${esc(pack.example)}</textarea>
    <p id="labHelp" class="muted">Edit the copied input or load a written example. Keep private information out.</p>
    <div class="a4-actions"><button type="button" id="labCheck">Check reply ${icon("send", { size: 18 })}</button>
      <button type="button" class="secondary" id="labLoad">Load sample reply</button>
      <button type="button" class="quiet" id="labReset">Reset</button></div>
  </div>
  <div class="a4-lab-results" id="labResults" role="status" tabindex="-1" aria-live="polite"></div>`;
}

export async function mountPractice(root, requested) {
  let task;
  try {
    const [{ examples }, { matchReplyRules }] = await Promise.all([import("./a4Examples.js"), import("./a4LocalChecks.js")]);
    if (!root.isConnected) return;
    const chosen = firstExample(examples, requested);
    const field = id => root.querySelector("#" + id);
    root.innerHTML = `<label for="labPack">Industry pack</label>
      <select id="labPack">${packOptions(examples, chosen.id)}</select><div id="labFields" class="a4-lab-grid"></div>`;
    const select = field("labPack");
    const edit = () => {
      const pack = firstExample(examples, select.value);
      field("labFields").innerHTML = labFields(pack);
      const text = field("labText"), output = field("labResults"), check = field("labCheck");
      const changed = () => {
        check.disabled = !text.value.trim();
        if (output.firstElementChild) output.textContent = "Your reply changed. Check it again to see which rules it meets.";
      };
      const grade = () => { output.innerHTML = practiceResult(pack, text.value, matchReplyRules); };
      text.addEventListener("input", changed);
      check.addEventListener("click", () => { grade(); output.focus(); });
      field("labLoad").addEventListener("click", () => { text.value = pack.reply; changed(); text.focus(); });
      field("labReset").addEventListener("click", () => { text.value = pack.example; check.disabled = false; grade(); text.focus(); });
      grade();
    };
    select.addEventListener("change", edit);
    edit();
    if (requested === chosen.id) task = field("labTask");
  } catch {
    root.textContent = "The practice examples could not load. Reopen the demo to try again.";
  } finally {
    root.removeAttribute("aria-busy");
  }
  // A specific pack link should land on the task. Leave any focus chosen during loading alone.
  if (task && document.activeElement === document.body && !document.hidden && !location.hash) task.focus();
}
