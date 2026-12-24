import { html } from "../look/html.js";
import { longResult } from "./longResult.js";
import { checkWords, planLine, stepLine, stopped, summary } from "./workFacts.js";

/** @param {string} id of this answer. With it an open step and the focus survive the next drawing of the page. */
export function steps(list, finished = false, id = "") {
  if (!list.length) return "";
  const lines = html`<ol class="c-work" aria-label="What it did">${list.map(step => html`<li>
    <details${id && step.id && html` id="${id}-${step.id}"`}><summary${id && step.id && html` id="${id}-${step.id}-line"`}><bdi>${stepLine(step)}</bdi></summary>${stopped(step) && html`<p>${stopped(step)}</p>`}
      <p class="pro">${step.text} · ${step.status || "No status"}</p>
      ${step.id && html`<code class="pro">${step.id}</code>`}
      ${step.output && (longResult(step.output) ?? html`<pre tabindex="0" class="${stopped(step) ? "pro" : ""}">${step.output}</pre>`)}</details></li>`)}</ol>`;
  const stale = list.some(step => step.status === "failed" && (step.output || step.text)?.includes("The file changed. Ask again."));
  return html`${stale && html`<p role="status">The file changed. Ask again.</p>`}
    ${finished ? html`<details class="c-work"${id && html` id="${id}-all"`}><summary>${summary(list)}</summary>${lines}</details>` : lines}`;
}

export function plans(task) {
  if (!task?.plans?.length || task.history?.status !== "authenticated") return "";
  return html`<details class="c-plan c-work"><summary>${planLine(task.plans[0].text)}</summary>
    <p>This is a plan. AMC checks the rules before each step.</p>
    ${task.plans.map(p => html`<pre tabindex="0">${p.text}</pre><p class="pro">${p.kind} · ${p.revision} · ${p.recordSha256}</p>`)}
  </details>`;
}

function outputFor(check, outputs) {
  const output = outputs?.find(o => o.checkId === check.id && o.outputEventId === check.outputEventId);
  return html`<details><summary>Check output</summary>
    ${output?.status === "available" ? html`<p>${output.redacted && "Private values hidden. "}${output.truncated && "Output shortened."}</p>
      <pre tabindex="0">${output.text || "(empty output)"}</pre>` : output?.status === "pruned"
      ? "AMC no longer keeps this output." : "AMC could not confirm the output."}
    <p class="pro">Event ${check.outputEventId} · Original fingerprint ${output?.payloadSha256 || "unavailable"}</p>
  </details>`;
}

export function checks(task) {
  const result = task?.validation;
  if (!result || result.status === "not-requested" && !task.validationSelection) return "";
  if (task.history?.status !== "authenticated") return html`<p>AMC could not check the record. No check results are available.</p>`;
  return html`<section class="c-work" aria-label="Checks"><strong>Checks${Number.isInteger(result.turn) && ` · Turn ${result.turn}`}</strong>
    ${result.checks.map(c => html`<p>${c.title} · ${checkWords(c)}${Number.isInteger(c.exitCode) && ` · Exit ${c.exitCode}`}
      ${c.reason}</p>${c.outputEventId && outputFor(c, task.validationOutputs)}`)}
    ${task.validationSelection?.checkIds.filter(id => !result.checks.some(c => c.id === id))
      .map(id => html`<p>${id} · No result recorded</p>`)}
    ${!result.checks.length && html`<p>${result.status === "pending" ? "Waiting for checks." : "No checks recorded."}</p>`}
    <p>These checks cover only the selected rules.</p></section>`;
}
