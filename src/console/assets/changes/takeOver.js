// "Take the changes over…" and "Remove the copy…" on the page Changes, for a chat in a copy of the folder (src/api/copiesRouter.ts).
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { letGo, wordsOf } from "./putBack.js";

const PATH = "/api/v1/copies", MOMENT = 120_000;
const KIND = { new: "New", removed: "Goes away", changed: "Changes" };
const LOST = "AMC did not answer in time. Open this page again to see what happened.";
const words = (error) => error.code?.startsWith("COPY_") ? error.message : wordsOf(error);
const list = (files) => html`<ul class="h-fates" role="list">${files.map(({ path, kind }) => html`<li><strong><bdi>${JSON.stringify(path).slice(1, -1)}</bdi></strong>${kind && html`<span>${KIND[kind]}</span>`}</li>`)}</ul>`;
const pick = ({ path, kind }, at) => html`<li><label><input type="checkbox" name="file" value="${at}" checked><span><strong><bdi>${JSON.stringify(path).slice(1, -1)}</bdi></strong><span>${KIND[kind]}</span></span></label></li>`;
const names = (paths) => list(paths.map((path) => ({ path })));
const password = (id) => html`<label for="${id}">Your password</label><input id="${id}" name="password" type="password" autocomplete="current-password" required maxlength="1024">`;
const NO = btn("Not now", { act: "amc-shut" }), CLOSE = html`<div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`;

/** Above the list: where this chat works, and what a person can do with it. */
export function copyPart({ data, owner, taken }) {
  if (!data?.folderCopy) return "";
  if (data.copyGone) return html`<p class="h-note">This chat worked in ${data.folderCopy}, a copy of the folder. The copy is gone. Its branch amc/${data.folderCopy} stays.</p>`;
  return html`<section class="h-gone" aria-label="The copy of this chat"><h2>This chat works in a copy of the folder</h2>
    ${taken ? html`<p data-result role="status">${taken.files === 1 ? "One file is" : `${taken.files} files are`} in your folder now. The copy is still there, and this chat can go on in it.</p>`
    : html`<p>The copy is called <strong>${data.folderCopy}</strong>. Your own files stay as they are until you take the changes over.</p>`}
    ${data.working ? "" : owner ? html`<div class="h-all">${btn("Take the changes over…", { act: "h-take", go: !taken })}${btn("Remove the copy…", { act: "h-copy-gone" })}</div>`
    : html`<p>Only an owner of this workspace can take the changes over. Ask one.</p>`}</section>`;
}

function takeView({ files, stays, more }) {
  if (files.length === 0 || more) return html`<h2 tabindex="-1">${more ? "Too many files" : "Nothing to take over"}</h2>
    <p>${more ? "This copy changed more files than AMC takes over at once. Commit them on the branch of the copy, then merge that branch with your own Git." : "Your folder has everything from this copy already."}</p>${CLOSE}`;
  const one = files.length === 1;
  return html`<h2 tabindex="-1">Take ${one ? "this change" : "these changes"} over?</h2>
    <p>Your folder gets ${one ? "it as an open change" : "them as open changes"}. When your folder changed in the same places, nothing happens and AMC says so.</p>
    <form data-act="h-take-yes">${one ? list(files) : html`<fieldset class="h-pick"><legend>Files for your folder</legend><ul role="list">${files.map(pick)}</ul></fieldset>
      <p class="soft">What you leave out stays in the copy. You can take it over later.</p>`}
    ${stays.length > 0 && html`<p><strong>${stays.length === 1 ? "This file stays" : "These files stay"} in the copy, because ${stays.length === 1 ? "it usually holds" : "they usually hold"} keys</strong></p>${names(stays)}`}
    ${password("h-take-word")}<div class="actions"><button type="submit" class="btn go">Take ${one ? "it" : "them"} over</button>${NO}</div></form>`;
}

function goneView({ name, branch, open, leftOut, taken, since }) {
  if (open.length > 0) return html`<h2 tabindex="-1">The copy holds open changes</h2><p>These files are in no commit, and you did not take them over yet. They would be lost with the copy. Take them over into your folder, or commit them. A commit stays on the branch ${branch}.</p>${names(open)}
    ${leftOut.length > 0 && html`<p>Git leaves these out, or they usually hold keys. They stay in the copy.</p>${names(leftOut)}`}
    <div class="actions">${btn("Take the changes over…", { act: "h-take", go: true })}${btn("Commit these files…", { act: "h-commit" })}${NO}</div>`;
  if (leftOut.length > 0) return html`<h2 tabindex="-1">The copy holds more files</h2><p>No commit takes these: Git leaves them out, or they usually hold keys. AMC does not delete them. Move or delete them yourself in <code>.agents/copies/${name}</code>. Then remove the copy.</p>${names(leftOut)}${CLOSE}`;
  return html`<h2 tabindex="-1">Remove the copy?</h2>
    <p>Its folder goes away. Every change in it is in a commit${taken.length > 0 && ", or your folder got it"}, and the branch <strong>${branch}</strong> stays. You can still read this chat, but it cannot go on.</p>
    ${since.length > 0 && html`<p>You took these files over, and your folder holds other words in them by now, or no longer has them. What the copy holds goes away with it.</p>${names(since)}`}
    <form data-act="h-gone-yes">${password("h-gone-word")}<div class="actions"><button type="submit" class="btn go">Remove the copy</button>${NO}</div></form>`;
}

/** `reload` reads the list of the page again. */
export function copyActs({ chat, agent, reload }) {
  const which = { chat, ...(agent !== "default" && { agentId: agent }) };
  let work = null; // what the open box shows
  const refused = (error, api) => {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    api.toast(words(error), { stay: true });
  };
  const ask = (view, label) => async (_, __, api) => {
    api.say("One moment.");
    try { work = await apiNativeRequest(`${PATH}/work?${new URLSearchParams(which)}`, { signal: AbortSignal.timeout(MOMENT) }); } catch (error) { return refused(error, api); }
    api.show(view(work), { label, look: "ask" });
  };
  /** The step after the password. A quiet chat holds the record of its copy open, so AMC lets it go first. */
  async function step(form, api, path, more = {}) {
    const field = form.elements.password, password = field.value;
    field.value = "";
    api.quiet(); // what the last try said
    api.say("One moment.");
    try {
      await letGo();
      return await apiNativeRequest(`${PATH}/${path}`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(MOMENT), body: { ...which, ...more, password } });
    } catch (error) {
      if (error.code === "PASSWORD_WRONG") field.focus(); else api.shut();
      if (typeof error.status === "number") refused(error, api); else api.toast(LOST, { stay: true });
      return null;
    }
  }
  return {
    "h-take": ask(takeView, "Take the changes over"),
    "h-copy-gone": ask(goneView, "Remove the copy"),
    "h-take-yes": async (_, form, api) => {
      const leave = [...form.querySelectorAll("[name=file]:not(:checked)")].map(({ value }) => work.files[Number(value)].path);
      if (leave.length === work.files.length) return api.toast("Choose at least one file.", { stay: true });
      const taken = await step(form, api, "take-over", { mark: work.mark, ...(leave.length > 0 && { leave }) });
      if (!taken) return;
      api.shut();
      api.toast("The changes are in your folder now."); // in place of an earlier refusal
      api.draw({ ...await reload(), done: null, made: null, taken });
    },
    "h-gone-yes": async (_, form, api) => {
      const gone = await step(form, api, "remove", { removeMark: work.removeMark });
      if (!gone) return;
      api.shut();
      api.toast(`The copy is gone. The branch ${gone.branch} stays.`, { stay: true });
      api.draw({ ...await reload(), done: null, made: null, taken: null });
    }
  };
}
