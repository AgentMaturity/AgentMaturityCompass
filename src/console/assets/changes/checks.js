// "Run my checks" on the page Changes: the signed checks of the folder, one after the other, and "Find checks for this project" (src/studio/folderChecks.ts).
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { wordsOf } from "./putBack.js";

const PATH = "/api/v1/changes/checks", MOMENT = 120_000;
const RESULT = { waits: "Waits", runs: "Running…", passed: "Passed", failed: "Failed", slow: "Took too long, so AMC stopped it", stopped: "Stopped", "not-run": "AMC could not run it", "left-out": "Left out, because an earlier check failed" };
const long = (seconds) => seconds < 60 ? `${seconds} seconds` : seconds < 120 ? "1 minute" : `${Math.floor(seconds / 60)} minutes`;

function row({ title, command, seconds, state, done }) {
  return html`<li><p><strong>${title}</strong> <span class="${state === "passed" ? "h-good" : ["failed", "slow", "not-run"].includes(state) ? "h-bad" : "soft"}">${RESULT[state]}</span></p>
    ${done?.fix && html`<p>How to repair it: ${done.fix}</p>`}
    ${done && html`<details${state !== "passed" && html` open`}><summary>What it printed</summary>${done.cut && html`<p class="soft">This is the end of it.</p>`}<pre tabindex="0">${done.text || "(nothing)"}</pre></details>`}
    ${done && done.record === null && html`<p class="soft">AMC could not write the last row of its record about it.</p>`}
    <p class="pro soft"><code>${command}</code>, at most ${long(seconds)}${Number.isInteger(done?.exitCode) && `, exit ${done.exitCode}`}</p></li>`;
}

/** The headline of the results, for the page and for the voice. */
function summary({ list, running }) {
  if (list.length === 0) return "No checks ran.";
  if (running) return "AMC runs your checks.";
  const passed = list.filter(({ state }) => state === "passed").length;
  return passed === list.length ? list.length === 1 ? "Your check passed." : `All ${list.length} checks passed.` : `${passed} of ${list.length} checks passed.`;
}

export const checksView = (checks) => checks && html`<section class="h-gone h-checks" aria-label="Checks"><h2>${summary(checks)}</h2>
  ${checks.list.some(({ state }) => state === "passed" || state === "failed") && html`<p class="soft">Completed checks ran on the files as they were at that moment, inside the fence of AMC and without the internet.</p>`}
  <ul role="list">${checks.list.map(row)}</ul>
  ${!checks.running && html`<p><a class="link" href="./ai-rules#checks">Change these checks</a></p>`}
  ${checks.running && html`<div class="actions">${btn("Stop the checks", { act: "h-checks-stop" })}</div>`}</section>`;

function findView({ found, problem }) {
  if (problem || found.length === 0) return html`<h2 tabindex="-1">${problem ? "No check can run here" : "This folder has no checks"}</h2>
    <p>${problem || "AMC looked for the tests and checks of this project and found none that it may start here."}</p>
    <div class="actions">${!problem && btn("Add a check", { to: "./ai-rules#checks" })}${btn("Close", { act: "amc-shut", go: true })}</div>`;
  return html`<h2 tabindex="-1">Use these checks?</h2>
    <p>AMC found them in this project. It runs them when you press "Run my checks", and after each answer that changed files.</p>
    <form data-act="h-checks-add"><fieldset class="h-pick"><legend>Checks of this folder</legend><ul role="list">${found.map(({ id, command, script, from, note }) => html`<li><label><input type="checkbox" name="check" value="${id}"${!note && html` checked`}>
      <span><strong>${command}</strong><span>${script ? html`Now: <code>${script}</code>` : `From ${from}`}${note && html`<br>${note}`}</span></span></label></li>`)}</ul></fieldset>
      <p>They can change files in this folder, as commands of the AI can. They cannot reach the internet.</p>
      <p>This changes the signed rules of the folder. A chat that is open now takes no more questions then. Open it: AMC offers a copy that goes on, or a new chat.</p>
      <label for="h-checks-word">Your password</label><input id="h-checks-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn go">Use these checks</button>${btn("Not now", { act: "amc-shut" })}</div></form>`;
}

export function checkActs({ chat, agent }) {
  const which = { chat, ...(agent !== "default" && { agentId: agent }) };
  let plan = null, stop = null;
  const refused = (error, api) => {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    api.toast(wordsOf(error), { stay: true });
  };
  async function run(api) {
    stop = new AbortController();
    const { signal } = stop;
    let list = plan.checks.map((check) => ({ ...check, state: "waits", done: null })), failed = Infinity;
    const show = (id, more) => { list = list.map((one) => one.id === id ? { ...one, ...more } : one); api.draw({ checks: { list, running: true } }); };
    try {
      for (const { id, stage, seconds } of plan.checks) {
        if (stage > failed) { show(id, { state: "left-out" }); continue; }
        show(id, { state: "runs" });
        const done = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.any([signal, AbortSignal.timeout((seconds + 60) * 1_000)]), body: { ...which, check: id, rules: plan.rules } });
        show(id, { state: done.result, done });
        if (done.result === "failed" || done.result === "slow") failed = Math.min(failed, stage);
      }
    } catch (error) {
      list = list.map((one) => ["runs", "waits"].includes(one.state) ? { ...one, state: "stopped" } : one);
      if (!signal.aborted) refused(error, api);
    } finally {
      stop = null;
      api.draw({ checks: { list, running: false } });
    }
    api.say(summary({ list, running: false }));
  }
  return {
    "h-checks": async (_, __, api) => {
      if (stop) return;
      api.say("One moment.");
      try { plan = await apiNativeRequest(`${PATH}?${new URLSearchParams(which)}`, { signal: AbortSignal.timeout(MOMENT) }); } catch (error) { return refused(error, api); }
      if (!stop && plan.checks.length > 0 && !plan.problem) return run(api);
      api.show(findView(plan), { label: "Checks of this folder", look: "ask" });
    },
    "h-checks-stop": () => stop?.abort(),
    "h-checks-add": async (_, form, api) => {
      const field = form.elements.password, password = field.value, ids = [...form.querySelectorAll("[name=check]:checked")].map(({ value }) => value);
      if (ids.length === 0) return api.toast("Choose at least one check.", { stay: true });
      field.value = "";
      try {
        plan = await apiNativeRequest(`${PATH}/add`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(MOMENT), body: { ...which, ids, mark: plan.mark, password } });
      } catch (error) {
        field.focus();
        return refused(error, api);
      }
      api.shut();
      api.toast("The checks are saved. Start a new chat for your next question.");
      await run(api);
    }
  };
}
