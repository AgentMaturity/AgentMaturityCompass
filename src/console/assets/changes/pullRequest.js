// "Prepare a pull request…" on the page Changes: title, text, the command and the page of the server (src/toolhub/pullRequestDraft.ts). AMC sends nothing.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { wordsOf } from "./putBack.js";

const SERVER = { "github.com": "GitHub", "gitlab.com": "GitLab" };

export function pullRequestView({ title, text, place, url, push, problem }) {
  return html`<h2 tabindex="-1">Prepare a pull request</h2>
    <p>AMC wrote these from your commits and this chat. Change them as you like. AMC sends nothing.</p>
    <div class="h-pr"><label for="h-pr-title">Title</label><input id="h-pr-title" type="text" maxlength="200" value="${title}">
      <label for="h-pr-text">Text</label><textarea id="h-pr-text" rows="8" maxlength="20000">${text}</textarea></div>
    <div class="actions">${btn("Copy the title", { act: "h-pr-copy", val: "h-pr-title", icon: "copy" })}${btn("Copy the text", { act: "h-pr-copy", val: "h-pr-text", icon: "copy" })}</div>
    ${problem && html`<p>${problem.words}</p>${problem.command && cmd(problem.command, null)}`}
    ${place && html`<p>It goes to <strong>${place.host}</strong>, owner <strong><bdi>${place.owner}</bdi></strong>, repository <strong><bdi>${place.repository}</bdi></strong>. Send your branch first. Type this in a terminal:</p>${cmd(push, null)}
      <p>Then open the page of ${SERVER[place.host]} and put title and text in.</p>`}
    <div class="actions">${url && html`<a class="btn go" href="${url}" target="_blank" rel="noopener noreferrer">Open ${SERVER[place.host]}</a>`}${btn("Close", { act: "amc-shut", go: !url })}</div>`;
}

export const pullRequestActs = ({ chat, agent }) => ({
  "h-pr": async (_, __, api) => {
    api.say("One moment.");
    try {
      const draft = await apiNativeRequest(`/api/v1/changes/pull-request?${new URLSearchParams({ chat, ...(agent !== "default" && { agentId: agent }) })}`, { signal: AbortSignal.timeout(120_000) });
      api.show(pullRequestView(draft), { label: "Prepare a pull request", look: "ask" });
    } catch (error) {
      if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
      api.toast(wordsOf(error), { stay: true });
    }
  },
  "h-pr-copy": (field, button, api) => api.copy(document.getElementById(field).value, { button })
});
