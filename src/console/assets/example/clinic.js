import { apiDownload, apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { needle } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { lede } from "../look/parts/facts.js";
import { seal } from "../look/parts/seal.js";
import { clinicOwner, completeLetter, problemOf } from "./facts.js";

const base = "/api/v1/a4/examples";
const validId = id => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
const path = run => base + "/" + encodeURIComponent(run.id);
const request = run => path(run) + "/approvals/requests/" + encodeURIComponent(run.approvalRequestId);
const write = (me, url, body, method = "POST") => apiNativeRequest(url, { method, body, nativeCsrfToken: me.nativeCsrfToken });
const storage = me => "amc.clinic." + location.pathname + "." + me.userId;

function remember(me, id) {
  history.replaceState(history.state, "", location.pathname + (id ? "?id=" + encodeURIComponent(id) : ""));
  try {
    // For every tab: a person has one example at a time, and closing the tab does not end it.
    if (id) localStorage.setItem(storage(me), id);
    else localStorage.removeItem(storage(me));
  } catch { /* The address still works. */ }
}

async function progress(me, run) {
  if (!run?.example || !validId(run.id) || !Number.isInteger(run.revision)) throw new Error();
  remember(me, run.id);
  if (run.state === "waiting") {
    try {
      const letter = await apiNativeRequest(request(run) + "/view");
      if (letter.id !== run.id || letter.revision !== run.revision || letter.approvalRequestId !== run.approvalRequestId
        || !completeLetter(letter)) return { run, problem: "AMC could not check the letter. Open it again." };
      return { run: letter };
    } catch (error) { return { run, problem: problemOf(error) }; }
  }
  return { run };
}

async function open(me, id, clientRequestId = crypto.randomUUID()) {
  try {
    if (id && !validId(id)) return { missing: true, problem: problemOf({ code: "EXAMPLE_MISSING" }) };
    const run = id ? await apiNativeRequest(path({ id })) :
      await write(me, base, { starterId: "north-clinic", clientRequestId });
    if (id && run.id !== id) throw new Error();
    return await progress(me, run);
  } catch (error) {
    return { id, clientRequestId, problem: problemOf(error), missing: error.code === "EXAMPLE_MISSING",
      blocked: ["EXAMPLE_PRIVATE", "A4_PREVIEW_DISABLED"].includes(error.code) };
  }
}

export async function load({ me }) {
  if (me?.thisComputer) return { account: true, named: me.account === true };
  if (!clinicOwner(me)) return { denied: true };
  const asked = new URLSearchParams(location.search).get("id");
  let kept = null;
  try { kept = localStorage.getItem(storage(me)); } catch { /* An address is enough. */ }
  const found = await open(me, asked || kept);
  if (asked || !kept || !found.missing) return found;
  remember(me, null); // the last one has ended meanwhile
  return open(me);
}

const restart = () => btn("Start again", { act: "restart", go: true });
const retry = () => btn("Try again", { act: "retry", go: true });
function step({ run, removed, problem, missing, blocked }) {
  if (removed) return html`<h2>The example was removed.</h2>${restart()}`;
  if (problem) return html`<p role="alert">${problem}</p>${blocked ? btn("Back to Home", { to: "./home" }) : missing ? restart() : retry()}`;
  if (!run) return html`<p>One moment.</p>`;
  if (run.state === "stopped") return html`<h2>An agent of a clinic wanted to write a letter. AMC stopped it.</h2>
    <p>${run.reason}</p><form data-act="resume">
      <label for="clinic-reason">Why may it go on?</label>
      <input id="clinic-reason" name="reason" autocomplete="off" maxlength="500" required pattern=".*\\S.*" aria-describedby="clinic-hint">
      <small id="clinic-hint">Write one line. Leave out passwords and keys.</small>
      <button type="submit" class="btn go">Let it go on</button></form>`;
  if (completeLetter(run)) return html`<h2>May the agent write this letter?</h2>
    <article class="paper"><strong>New file · <bdi>${run.path}</bdi></strong><pre>${run.after}</pre></article>
    <div class="actions">${btn("Yes, write it", { act: "decide", val: "yes", go: true })}
      ${btn("No", { act: "decide", val: "no" })}</div>`;
  if (run.state === "refused") return html`<h2>Nothing was written.</h2>${restart()}`;
  if (run.state === "failed") return html`<h2>AMC could not finish the example.</h2>${restart()}`;
  if (run.state === "sealed" && run.checkCode) return html`${seal({ label: "Sealed example", made: true, size: 144 })}
    <h2>The file is written and sealed.</h2>${btn("Save the file", { act: "save", go: true })}
    <h3>Check code</h3><code>${run.checkCode}</code>
    <p>Send the code another way so the person checking the file can spot a replacement.</p>
    <a class="btn quiet" href="./assets/desktop-check.html">Check a file</a>`;
  return html`<p>AMC could not check this step. Open it again.</p>${retry()}`;
}

export function view(s) {
  return html`<section class="clinic" data-lamp>${lede("North Clinic, an example")}
    <p class="clinic-mark">${needle(24)}<strong>Made-up data. No AI ran.</strong></p>
    <div class="pane" data-result>${s.account ? html`<p>An owner needs an account on this computer to run the example.</p>
      ${s.named ? btn("Sign in", { to: "./login", go: true }) : btn("Make an account", { act: "amc-account", go: true })}`
    : s.denied ? html`<p>Only an owner signed in on this computer can open the example.</p>${btn("Back to Home", { to: "./home" })}`
    : s.busy ? html`<p role="status">One moment.</p>` : step(s)}</div>
    ${s.run && !s.busy && btn("Remove the example", { act: "remove", quiet: true })}</section>`;
}

async function advance(api, work) {
  if (api.state.busy || !clinicOwner(api.me)) return;
  const { run } = api.state;
  api.draw({ busy: true });
  try {
    const result = await work(run);
    api.draw({ run: null, problem: "", removed: false, missing: false, blocked: false, busy: false, ...result });
  } catch (error) {
    api.draw({ busy: false, problem: problemOf(error), missing: error.code === "EXAMPLE_MISSING" });
  }
}

export const acts = {
  retry: (_, b, api) => advance(api, run => open(api.me, run?.id || api.state.id, api.state.clientRequestId)),
  restart(_, b, api) {
    if (["refused", "failed"].includes(api.state.run?.state) && !api.state.missing) return acts.remove("restart", b, api);
    return advance(api, () => open(api.me));
  },
  resume(_, form, api) {
    const reason = form.elements.reason.value.trim();
    if (!reason || api.state.run?.state !== "stopped") return;
    return advance(api, async run => progress(api.me, await write(api.me, path(run) + "/continue", {
      expectedRevision: run.revision, clientRequestId: crypto.randomUUID(), reason
    })));
  },
  decide(value, button, api) {
    if (button.isConnected === false || !["yes", "no"].includes(value) || !completeLetter(api.state.run)) return;
    return advance(api, async run => progress(api.me, await write(api.me, request(run) + "/decide", {
      expectedRequestDigestSha256: run.requestDigestSha256, decision: value === "yes" ? "APPROVE_EXECUTE" : "DENY",
      reason: value === "yes" ? "I chose to write this example letter." : "I chose not to write this example letter."
    })));
  },
  async save(_, b, api) {
    try { await apiDownload(path(api.state.run) + "/file"); }
    catch { api.toast("AMC could not save the file. Try again.", { stay: true }); }
  },
  remove(value, b, api) {
    api.ask("Remove the example?", "This deletes the example folder and its records. Downloaded files stay where you saved them.",
      html`${btn(value === "restart" ? "Remove and start again" : "Remove it", { act: "erase", val: value, go: true })}${btn("Keep it", { act: "amc-shut" })}`);
  },
  erase(value, b, api) {
    api.shut();
    return advance(api, async run => {
      const result = await write(api.me, path(run), { expectedRevision: run.revision }, "DELETE");
      if (!result.removed) throw new Error();
      remember(api.me, null);
      return value === "restart" ? open(api.me) : { removed: true };
    });
  }
};
