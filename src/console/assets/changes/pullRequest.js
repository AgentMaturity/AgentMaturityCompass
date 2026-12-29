// "Prepare a pull request…" and "Send my branch…" on the page Changes: title, text, the way of the branch, and the page of the
// server (src/toolhub/sendBranch.ts). AMC sends the branch only when the owner gives the password here.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { wordsOf } from "./putBack.js";

const PATH = "/api/v1/changes/pull-request", MOMENT = 200_000;
export const SERVER = { "github.com": "GitHub", "gitlab.com": "GitLab" };
const CHECKS = "This project checks a branch before it goes out. AMC does not start that check. To run it, copy the command.";
const SENT = "Your branch is on the server.";
const LOST = "AMC did not answer in time. The branch may be on the server. Look at its page.";

/** The form for the password, or the command for a terminal when AMC cannot send this branch. */
function wayOut({ push, send }) {
  if (send.problem) return html`<p>${send.problem}</p>${cmd(push, null)}`;
  return html`<p>This computer expects to send ${send.commits === 1 ? "1 commit" : `${send.commits} commits`}. The latest commit is <code>${send.commit.slice(0, 12)}</code>. AMC sends this branch once and overwrites nothing there.</p>
    ${send.checks && html`<p>${CHECKS}</p>`}
    <form data-act="h-send"><label for="h-send-word">Your password</label><input id="h-send-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
    <div class="actions"><button type="submit" class="btn go">Send my branch</button>${btn("Copy the command", { act: "h-pr-command", icon: "copy" })}</div></form>`;
}

/** `only`: the person wants to send the branch, and title and text come after it. */
function pullRequestView({ title, text, branch, place, url, problem, ...way }, only) {
  const ready = !place || way.send.there;
  return html`<h2 tabindex="-1">${only ? "Send your branch" : "Prepare a pull request"}</h2>
    ${!only && html`<p>AMC wrote these from your commits and this chat. Change them as you like.</p>
    <div class="h-pr"><label for="h-pr-title">Title</label><input id="h-pr-title" type="text" maxlength="200" value="${title}">
      <label for="h-pr-text">Text</label><textarea id="h-pr-text" rows="${place ? 5 : 8}" maxlength="20000">${text}</textarea></div>
    <div class="actions">${btn("Copy the title", { act: "h-pr-copy", val: "h-pr-title", icon: "copy" })}${btn("Copy the text", { act: "h-pr-copy", val: "h-pr-text", icon: "copy" })}</div>`}
    ${problem && html`<p>${problem.words}</p>${problem.command && cmd(problem.command, null)}`}
    ${place && html`<p>${ready ? "This computer last saw the same commit on" : only ? "It goes to" : "First your branch goes to"} <strong>${place.host}</strong>, owner <strong><bdi>${place.owner}</bdi></strong>, repository <strong><bdi>${place.repository}</bdi></strong>, branch <strong><bdi>${branch}</bdi></strong>.</p>
      ${!ready && wayOut(way)}${!only && html`<p>${ready ? "Open" : "Then open"} the page of ${SERVER[place.host]} and put title and text in.</p>`}`}
    <div class="actions">${url && !only && html`<a class="btn${ready && " go"}" href="${url}" target="_blank" rel="noopener noreferrer">Open ${SERVER[place.host]}</a>`}${btn(only && place && !way.send.problem ? "Not now" : "Close", { act: "amc-shut", go: !url })}</div>`;
}

export const pullRequestActs = ({ chat, agent }) => {
  const which = { chat, ...(agent !== "default" && { agentId: agent }) };
  let draft = null;
  const show = (api, only = false) => api.show(pullRequestView(draft, only), { label: only ? "Send your branch" : "Prepare a pull request", look: "ask" });
  const refused = (error, api) => {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    api.toast(wordsOf(error), { stay: true });
  };
  return {
    "h-pr": async (only, _, api) => {
      api.say("One moment.");
      try { draft = await apiNativeRequest(`${PATH}?${new URLSearchParams(which)}`, { signal: AbortSignal.timeout(MOMENT) }); } catch (error) { return refused(error, api); }
      show(api, only === "send" && !draft.send?.there);
    },
    "h-pr-copy": (field, button, api) => api.copy(document.getElementById(field).value, { button }),
    "h-pr-command": (_, button, api) => api.copy(draft.push, { button }),
    "h-send": async (_, form, api) => {
      const field = form.elements.password, password = field.value, button = form.querySelector("[type=submit]"), { place, branch, send } = draft;
      field.value = "";
      button.disabled = true;
      api.say("AMC sends your branch.");
      let done;
      try {
        done = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(MOMENT), body: { ...which, ...place, branch, commit: send.commit, password } });
      } catch (error) {
        if (typeof error.status !== "number") {
          api.shut();
          return api.toast(LOST, { stay: true });
        }
        button.disabled = false;
        field.focus();
        return refused(error, api);
      }
      if (!form.isConnected) return api.toast(SENT);
      // What the person changed in the words meanwhile stays.
      const now = (id, before) => document.getElementById(id)?.value ?? before;
      draft = { ...draft, title: now("h-pr-title", draft.title), text: now("h-pr-text", draft.text), send: { ...send, there: true } };
      api.draw({ made: { ...api.state.made, sent: { ...place, branch, commit: send.commit } } });
      show(api);
      api.toast(done.record === null ? `${SENT} AMC could not write the last row of its record about it.` : SENT);
    }
  };
};
