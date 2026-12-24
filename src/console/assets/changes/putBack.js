// "Put back" on the page Changes: first the files and what happens to each, then the password (src/studio/putFilesBack.ts).
import { apiNativeRequest } from "../api.js";
import { draft, keepDraft } from "../chat/bar.js";
import { act, chats } from "../chat/server.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { plainErrorText } from "../plainError.js";

const PATH = "/api/v1/changes/put-back", MOMENT = 120_000, MOST = 300; // milliseconds: many files take a while; and what the address takes at once
const WHAT = { back: "The text from before comes back.", again: "It is not there now. It comes back.", gone: "The AI made it. It goes away.", already: "It is back already." };
const listed = (words) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
export const sentence = (answer, paths) => `I put ${paths.length === 1 ? "this file" : "these files"} back to the state before ${answer ? `your answer ${answer}` : "this chat"}: ${paths.join(", ")}.`;

/** What AMC says itself. Everything else gets the words that every page has. */
export const wordsOf = (error) => /^(CHAT_|CHANGES_|INPUT_INVALID|PASSWORD_|TOO_MANY_TRIES|READ_ONLY)/.test(error.code ?? "") ? error.message : plainErrorText(error);

function fate({ path, what, later }) {
  return html`<li><strong><bdi>${path}</bdi></strong><span>${WHAT[what]}${what !== "already" && later.length > 0
    && ` What answer${later.length === 1 ? "" : "s"} ${listed(later.map(String))} wrote in it goes too.`}</span></li>`;
}

/** The box: the list stands before the password. */
export function putBackView({ answer, files, stays, otherSteps }) {
  const todo = files.filter(({ what }) => what !== "already");
  return html`<h2 tabindex="-1">${todo.length ? `Put ${todo.length === 1 ? "this file" : `${todo.length} files`} back?` : "Nothing to put back"}</h2>
    <p>${answer ? `Back to the state before answer ${answer}.` : "Back to the state before this chat."}</p>
    ${files.length > 0 && html`<ul class="h-fates" role="list">${files.map(fate)}</ul>`}
    ${stays.length > 0 && html`<p><strong>${stays.length === 1 ? "This file stays" : "These files stay"}</strong></p>
      <ul class="h-fates" role="list">${stays.map(({ path, why }) => html`<li><strong><bdi>${path}</bdi></strong><span>${why}</span></li>`)}</ul>`}
    ${otherSteps > 0 && html`<p>What a command or another program changed stays as it is.</p>`}
    ${todo.length ? html`<p>What the AI wrote in ${todo.length === 1 ? "this file" : "these files"} is gone afterwards.</p>
      <form data-act="h-yes"><label for="h-word">Your password</label>
        <input id="h-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
        <div class="actions"><button type="submit" class="btn go">Put ${todo.length === 1 ? "it" : "them"} back</button>${btn("Not now", { act: "amc-shut" })}</div></form>`
    : html`<div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`}`;
}

/** A quiet chat holds the record of this folder open. The next question opens it again by itself. Some chats AMC cannot let
 *  go, such as an example or one that another window uses. They stop nothing here: AMC looks for an open chat again before a change. */
export async function letGo() {
  for (const task of await chats()) if (task.sessionId && ["idle", "failed"].includes(task.state)) {
    try { await act(task, "release"); } catch (error) { if (error.status === 401) throw error; }
  }
}

/** The presses of the page. `reload` reads the list of the page again. */
export function putBackActs({ chat, agent, reload }) {
  const which = (answer) => ({ chat, ...(agent !== "default" && { agentId: agent }), ...(answer && { answer }) });
  let asked = null; // what the open box shows
  return {
    "h-back": async (path, _, api) => {
      const answer = api.state.scope === "answer" ? Number(api.state.answer) : null;
      api.say("One moment.");
      try {
        await letGo();
        const plan = await apiNativeRequest(`${PATH}?${new URLSearchParams(which(answer))}`, { signal: AbortSignal.timeout(MOMENT) });
        const mine = (file) => !path || file.path === path;
        asked = { answer, head: plan.head, files: plan.files.filter(mine), stays: plan.stays.filter(mine), otherSteps: path ? 0 : plan.otherSteps };
      } catch (error) {
        if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
        return api.toast(wordsOf(error), { stay: true });
      }
      if (asked.files.length > MOST) return api.toast(`AMC puts at most ${MOST} files back at a time. Open one answer after the other and put its files back.`, { stay: true });
      api.show(putBackView(asked), { label: "Put files back", look: "ask" });
    },
    // For a person who is no owner: the command works only while no chat of this folder is open.
    "h-back-copy": async (words, button, api) => {
      await api.copy(words, { button });
      await letGo().catch((error) => { if (error.status === 401) throw error; });
    },
    "h-yes": async (_, form, api) => {
      const field = form.elements.password, password = field.value, { answer, head, files } = asked;
      field.value = "";
      let done;
      try {
        done = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(MOMENT),
          body: { ...which(answer), head, password, files: files.filter(({ what }) => what !== "already").map(({ path }) => path) } });
      } catch (error) {
        if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
        if (error.code !== "PASSWORD_WRONG") api.shut();
        else field.focus();
        return api.toast(wordsOf(error), { stay: true });
      }
      api.shut();
      const back = done.files.filter((file) => file.done).map(({ path }) => path), left = done.files.filter((file) => !file.done).map(({ path }) => path);
      if (back.length) {
        const page = location.pathname.replace(/\/changes(?:\.html)?$/, "/chat");
        keepDraft(chat, [draft(chat, page), sentence(answer, back)].filter(Boolean).join("\n\n"), page);
      }
      api.toast(left.length ? "Not every file is back." : back.length === 1 ? "This file is back." : "The files are back."); // in place of an earlier refusal
      api.draw({ ...await reload(), done: { back, left } });
    }
  };
}
