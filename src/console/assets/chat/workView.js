import { getCurrentUser } from "../api.js";
import { clock } from "../home/facts.js";
import { html } from "../look/html.js";
import { askAgain } from "./again.js";
import { ico } from "../look/icons.js";
import { cmd } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { longResult } from "./longResult.js";
import { byRule, changedFiles, checkWords, closedFile, fileOf, neverRule, outputWords, outsideList, planLine, serverClosed, siteClosed, stepLine, stopped, summary, usedUp, waitsFor } from "./workFacts.js";

/** Under a command that wanted to start a server, in an answer and in the background. */
export const noServers = html`<p class="c-reach">Commands start no servers here. An owner can change that: <a class="link" href="./ai-rules#servers">Let commands start servers</a></p>`;
/** The way out after a step whose end AMC does not know. The second line files the question, and AMC then prints the last two. */
const resolving = id => html`${cmd(`amc approvals login --username YOUR_NAME --token-file ~/amc-${id}.session`, null)}
  ${cmd(`amc action resolve ${id} --effect applied --note "I looked at the files" --session-token-file ~/amc-${id}.session`, null)}
  <p>Write your own name in the first line. Write not_applied in the second one when the step changed nothing. AMC then shows the next two lines.</p>`;

/** The changed lines of a result, with the sign that each has anyway. Everything else stays as it is. */
function coloured(output) {
  if (!/^@@ -\d/m.test(output)) return output;
  let inside = false;
  return output.split("\n").map((line, at) => {
    inside = line.startsWith("@@ -") || inside && /^[ +\\-]/.test(line) && !line.startsWith("--- a/");
    const kind = inside && (line[0] === "+" ? "c-came" : line[0] === "-" ? "c-went" : "");
    return html`${at > 0 && "\n"}${kind ? html`<span class="${kind}">${line}</span>` : line}`;
  });
}

/** `id` of this answer: with it an open step and the focus survive the next drawing of the page. `task`: with a chat that works in the
 *  folder, a step leads to its file. `again`: the last answer of a chat that goes on, so the person can ask for a step once more.
 *  @param {object | null} [task] */
export function steps(list, finished = false, id = "", task = null, again = false) {
  if (!list.length) return "";
  const lines = html`<ol class="c-work" aria-label="What it did">${list.map(step => html`<li>
    <details${id && step.id && html` id="${id}-${step.id}"`}><summary${id && step.id && html` id="${id}-${step.id}-line"`}><bdi${step.readFolder && html` data-named`}>${stepLine(step, task)}</bdi></summary>${stopped(step) && html`<p>${stopped(step)}${step.refused?.by === "rule" && !waitsFor(step) && finished && " Your yes would not change that."}${(neverRule(step) || outsideList(step) || closedFile(step)) && html` <a class="link" href="./ai-rules">See the rules</a>`}${usedUp(step) && html` <a class="link" href="./house-rules">See the numbers for a day</a>`}</p>`}${
      step.allowed && html`<p>Ran without a question. ${step.allowed.by === getCurrentUser()?.username ? "You" : step.allowed.by} allowed it at ${clock(step.allowed.since)}.</p>`}
      ${byRule(step) && html`<p>Ran without a question. Rule: <bdi>${byRule(step)}</bdi>. <a class="link" href="./ai-rules">See the rules</a></p>`}
      ${waitsFor(step) && resolving(waitsFor(step))}
      <p class="pro">${step.text} · ${step.status || "No status"}</p>
      ${step.id && html`<code class="pro">${step.id}</code>`}
      ${task?.tools === "workspace" && fileOf(step) && html`<a class="c-act" href="${filesLink(task)}&file=${encodeURIComponent(fileOf(step))}">${ico("file", 18)}Look at this file</a>`}
      ${step.output && (longResult(step.output) ?? html`<pre tabindex="0" class="${stopped(step) ? "pro" : ""}">${coloured(outputWords(step.output))}</pre>`)}</details>${
        again && step.id && step.refused?.again && askAgain(step)}</li>`)}</ol>`;
  const stale = list.some(step => step.status === "failed" && (step.output || step.text)?.includes("The file changed. Ask again."));
  return html`${stale && html`<p role="status">The file changed. Ask again.</p>`}
    ${finished && !task?.folderCopy && list.some(siteClosed) && html`<p class="c-reach">A command could not reach a web site, because it is closed. ${again && owner(getCurrentUser())
      ? html`<button type="button" class="btn quiet" data-act="reach-open">Open the site…</button>` : html`<a class="link" href="./ai-rules#reach">See which one</a>`}</p>`}
    ${finished && !task?.folderCopy && list.some(step => /^(?:bash|job_output)(?:\s|$)/.test(step.text) && serverClosed(step.output)) && noServers}
    ${finished && !task?.folderCopy && [...new Set(list.flatMap(step => step.missed ?? []))].map(name => html`<p class="c-reach"><span><code>${name}</code> has a value where AMC runs, but commands do not get it.</span> <a class="link" href="./ai-rules#names">Values for commands</a></p>`)}
    ${finished ? html`<details class="c-work"${id && html` id="${id}-all"`} ${again && list.some(step => step.refused?.again) && html`open`}><summary>${summary(list)}</summary>${lines}</details>` : lines}`;
}

/** The page Changes for one answer, or for the whole chat. Only a chat in a folder has one. `back`: it asks at once what to put back. */
export const changesLink = (task, answer, back = false) => `./changes?${new URLSearchParams({ ...(task.agentId && task.agentId !== "default" && { agent: task.agentId }),
  chat: task.taskId, ...(answer && { answer }), ...(back && { back: "1" }) })}`;
/** The files of the folder, beside this chat. */
export const filesLink = (task) => `${changesLink(task)}&view=files`;
export const whatChanged = (turn, task) => task.tools === "workspace" && changedFiles(turn.steps)
  && html`<a class="c-act" href="${changesLink(task, turn.n ?? turn.part)}">${ico("file", 18)}What changed</a>`;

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

const CHECK_WHY = { "execution-denied": "A rule or a person did not allow it.", "day-limit": "This workspace reached its limit for today. An owner can change it in House rules." };

export function checks(task) {
  const result = task?.validation;
  if (!result || result.status === "not-requested" && !task.validationSelection) return "";
  if (task.history?.status !== "authenticated") return html`<p>AMC could not check the record. No check results are available.</p>`;
  return html`<section class="c-work" aria-label="Checks"><strong>Checks${Number.isInteger(result.turn) && ` · Turn ${result.turn}`}</strong>
    ${result.checks.map(c => html`<p>${c.title} · ${checkWords(c)}${Number.isInteger(c.exitCode) && ` · Exit ${c.exitCode}`}
      ${CHECK_WHY[c.reason] ?? c.reason}</p>${c.outputEventId && outputFor(c, task.validationOutputs)}`)}
    ${task.validationSelection?.checkIds.filter(id => !result.checks.some(c => c.id === id))
      .map(id => html`<p>${id} · No result recorded</p>`)}
    ${!result.checks.length && html`<p>${result.status === "pending" ? "Waiting for checks." : "No checks recorded."}</p>`}
    <p>These checks cover only the selected rules.</p></section>`;
}
