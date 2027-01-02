// "Put back" on the page Changes: the files, the chat, or both go back to before one answer. First what happens to each, then the
// password for the files (src/studio/putFilesBack.ts). The chat goes back in a copy, so nothing that was said is lost.
import { apiNativeRequest } from "../api.js";
import { draft, keepDraft } from "../chat/bar.js";
import { newNumber } from "../chat/ask.js";
import { writing } from "../chat/live.js";
import { REST } from "../chat/send.js";
import { act, canMove, chats, read as readChat } from "../chat/server.js";
import { turnsOf } from "../chat/turns.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { plainErrorText } from "../plainError.js";

const PATH = "/api/v1/changes/put-back", MOMENT = 120_000, MOST = 300; // milliseconds: many files take a while; and what the address takes at once
const WHAT = { back: "The text from before comes back.", again: "It is not there now. It comes back.", gone: "The AI made it. It goes away.", already: "It is back already." };
const listed = (words) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
const sentence = (answer, paths) => `I put ${paths.length === 1 ? "this file" : "these files"} back to the state before ${answer ? `your answer ${answer}` : "this chat"}: ${paths.join(", ")}.`;

/** What AMC says itself. Everything else gets the words that every page has. */
export const wordsOf = (error) => /^(CHAT_|CHANGES_|INPUT_INVALID|PASSWORD_|TOO_MANY_TRIES|READ_ONLY)/.test(error.code ?? "") ? error.message : plainErrorText(error);

function fate({ path, what, later }) {
  return html`<li><strong><bdi>${path}</bdi></strong><span>${WHAT[what]}${what !== "already" && later.length > 0
    && ` What answer${later.length === 1 ? "" : "s"} ${listed(later.map(String))} wrote in it goes too.`}</span></li>`;
}

/** What happens to the files of one list. */
function fates({ files, stays, otherSteps }) {
  const todo = files.filter(({ what }) => what !== "already");
  return html`${files.length > 0 && html`<ul class="h-fates" role="list">${files.map(fate)}</ul>`}
    ${stays.length > 0 && html`<p><strong>${stays.length === 1 ? "This file stays" : "These files stay"}</strong></p>
      <ul class="h-fates" role="list">${stays.map(({ path, why }) => html`<li><strong><bdi>${path}</bdi></strong><span>${why}</span></li>`)}</ul>`}
    ${otherSteps > 0 && html`<p>What a command, a helper or another program changed stays as it is.</p>`}
    ${todo.length > 0 && html`<p>What the AI wrote in ${todo.length === 1 ? "this file" : "these files"} is gone afterwards.</p>`}`;
}
const PASSWORD = html`<label for="h-word">Your password</label>
  <input id="h-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">`;
const NO = btn("Not now", { act: "amc-shut" });

/** The box: the list stands before the password. */
export function putBackView({ answer, plans, chat }) {
  if (chat) return choiceView(answer, plans, chat);
  const todo = plans.files.files.filter(({ what }) => what !== "already");
  return html`<h2 tabindex="-1">${todo.length ? `Put ${todo.length === 1 ? "this file" : `${todo.length} files`} back?` : "Nothing to put back"}</h2>
    <p>${answer ? `Back to the state before answer ${answer}.` : "Back to the state before this chat."}</p>
    ${fates(plans.files)}
    ${todo.length ? html`<form data-act="h-yes">${PASSWORD}
        <div class="actions"><button type="submit" class="btn go">Put ${todo.length === 1 ? "it" : "them"} back</button>${NO}</div></form>`
    : html`<div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`}`;
}

/** What a list says when the person takes it. Without a file that changes there is nothing to confirm. */
const idle = ({ files }) => files.every(({ what }) => what === "already");
const newChat = ({ added }, answer) => `You go on in a new chat with your questions and the finished answers before question ${answer}. The steps stay in this chat, and this chat stays in your list. Your question ${answer} waits in the message field, so you can change it.${added ? " Add its files again." : ""}`;
const CHOICES = [["files", "The files", "The chat goes on here."], ["both", "The files and the chat", "Everything is as it was before that question."], ["chat", "Only the chat", "The files stay as they are now."]];
/** Before answer 2 or a later one the chat can go back too. */
function choiceView(answer, plans, chat) {
  const first = idle(plans.files) ? "chat" : "files", canTake = (what) => what === "chat" || !idle(plans[what]);
  return html`<h2 tabindex="-1">Go back to before answer ${answer}?</h2>
    <form data-act="h-yes"><fieldset class="h-pick"><legend>What goes back?</legend>${CHOICES.filter(([what]) => canTake(what)).map(([what, name, why]) =>
      html`<label><input type="radio" name="back" value="${what}"${what === first && html` checked`}><span><strong class="is-words">${name}</strong><span>${why}</span></span></label>`)}</fieldset>
      ${["files", "both"].map((what) => html`<div data-of="${what}"${what !== first && html` hidden`}>${fates(plans[what])}</div>`)}
      <p data-of="chat both"${first === "files" && html` hidden`}>${newChat(chat, answer)}</p>
      <div data-of="files both"${first === "chat" && html` hidden`}>${PASSWORD}</div>
      <div class="actions"><button type="submit" class="btn go">Go back</button>${NO}</div></form>`;
}
/** Shows the part of the choice. Nobody types a password for the chat alone. */
function follow(form) {
  const show = () => {
    const now = form.elements.back.value;
    for (const part of form.querySelectorAll("[data-of]")) part.hidden = !part.dataset.of.split(" ").includes(now);
    form.elements.password.disabled = now === "chat";
  };
  show();
  form.addEventListener("change", show);
}

/** A quiet chat holds the record of this folder open. The next question opens it again by itself. Some chats AMC cannot let
 *  go, such as an example or one that another window uses. They stop nothing here: AMC looks for an open chat again before a change. */
export async function letGo() {
  for (const task of await chats()) if (task.sessionId && ["idle", "failed"].includes(task.state)) {
    try { await act(task, "release", REST); } catch (error) { if (error.status === 401) throw error; }
  }
}

/** The presses of the page. `reload` reads the list of the page again. */
export function putBackActs({ chat, agent, reload }) {
  const which = (answer) => ({ chat, ...(agent !== "default" && { agentId: agent }), ...(answer && { answer }) });
  let asked = null; // what the open box shows
  const list = (answer, onward) => apiNativeRequest(`${PATH}?${new URLSearchParams({ ...which(answer), ...(onward && { onward: "1" }) })}`, { signal: AbortSignal.timeout(MOMENT) });
  async function includingLater(answer) {
    try { return await list(answer, true); }
    catch (error) {
      // A later answer can undo every edit. The chat can still go back.
      if (error.code !== "CHANGES_NONE") throw error;
      return { files: [], stays: [], otherSteps: 0 };
    }
  }
  const page = () => location.pathname.replace(/\/changes(?:\.html)?$/, "/chat");
  /** The question that the chat would go back to, or null when the chat cannot. */
  async function questionOf(answer) {
    const { task, events } = await readChat(chat), turn = turnsOf(events, task).find(({ n }) => n === answer);
    return canMove(task) && !task.trial && !task.queue && !task.continuedBy && turn?.you ? { task, words: turn.you, added: turn.files.length + turn.pictures.length > 0 } : null;
  }
  /** A new chat with the words up to that question. The steps stay in the old one, and the old one stays as it is. */
  async function goBackInChat(answer) {
    const { task, words } = await questionOf(answer); // read again: the chat was let go meanwhile
    const { taskId } = await act(task, "fork", { clientRequestId: newNumber(), words: true, upTo: answer - 1, stepsStay: true });
    keepDraft(taskId, words, page());
    location.assign(`./chat?${new URLSearchParams({ ...(agent !== "default" && { agent }), chat: taskId })}`);
  }
  const refused = async (error, api) => {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    const other = error.code === "CHANGES_LIVE_WRITER" && (await chats().catch(() => [])).find((task) => task.taskId !== chat && writing(task));
    if (!other) return api.toast(wordsOf(error), { stay: true });
    api.toast(html`“<span data-named>${other.title}</span>” still works in this folder, or waits for your yes. Answer it or stop it first. No file was changed.`, { stay: true,
      button: btn("Open that chat", { to: `./chat?${new URLSearchParams({ ...(agent !== "default" && { agent }), chat: other.taskId })}` }) });
  };
  return {
    "h-back": async (path, _, api) => {
      const answer = api.state.scope === "answer" ? Number(api.state.answer) : null;
      api.say("One moment.");
      try {
        await letGo();
        const plan = await list(answer), mine = (file) => !path || file.path === path;
        const words = !path && answer > 1 ? await questionOf(answer) : null;
        asked = { answer, chat: words, plans: { files: { ...plan, files: plan.files.filter(mine), stays: plan.stays.filter(mine), otherSteps: path ? 0 : plan.otherSteps }, both: words && await includingLater(answer) } };
      } catch (error) {
        return refused(error, api);
      }
      if (Object.values(asked.plans).some((plan) => plan?.files.length > MOST)) return api.toast(`AMC puts at most ${MOST} files back at a time. Open one answer after the other and put its files back.`, { stay: true });
      api.show(putBackView(asked), { label: "Put files back", look: "ask" });
      if (asked.chat) follow(document.querySelector('[data-act="h-yes"]'));
    },
    // For a person who is no owner: the command works only while no chat of this folder is open.
    "h-back-copy": async (words, button, api) => {
      await api.copy(words, { button });
      await letGo().catch((error) => { if (error.status === 401) throw error; });
    },
    "h-yes": async (_, form, api) => {
      const field = form.elements.password, password = field.value, { answer } = asked, what = form.elements.back?.value ?? "files", plan = asked.plans[what];
      field.value = "";
      let back = [], left = [];
      if (plan) {
        let done;
        try {
          done = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(MOMENT),
            body: { ...which(answer), ...(what === "both" && { onward: true }), head: plan.head, password, files: plan.files.filter((file) => file.what !== "already").map(({ path }) => path) } });
        } catch (error) {
          if (error.code !== "PASSWORD_WRONG") api.shut();
          else field.focus();
          return refused(error, api);
        }
        back = done.files.filter((file) => file.done).map(({ path }) => path);
        left = done.files.filter((file) => !file.done).map(({ path }) => path);
      }
      let stopped = left.length > 0 && what === "both" ? "The chat did not go back, because not every file is back." : "";
      if (what !== "files" && !stopped) {
        api.say("One moment.");
        try { return await goBackInChat(answer); } catch (error) {
          if (error.status === 401) throw error;
          if (!plan) return refused(error, api);
          stopped = `The files are back, but the chat did not go back. ${wordsOf(error)}`;
        }
      }
      api.shut();
      if (back.length) keepDraft(chat, [draft(chat, page()), sentence(answer, back)].filter(Boolean).join("\n\n"), page());
      api.toast(stopped || (left.length ? "Not every file is back." : back.length === 1 ? "This file is back." : "The files are back."), stopped ? { stay: true } : undefined); // in place of an earlier refusal
      api.draw({ ...await reload(), done: { back, left } });
    }
  };
}
