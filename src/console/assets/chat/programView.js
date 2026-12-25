// Personal programs have their own sign-in, history and limits. Keep them out of model choices.
import { trustButton, trustStep } from "../folders/card.js";
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { ruled } from "../look/parts/aiRules.js";

const messages = {
  HELPER_DISABLED: "This helper is off. Choose another way to chat.",
  PROGRAM_CHANGED: "The program changed. Check it again.",
  SIGN_IN_REQUIRED: "You need to sign in to Codex.",
  CHAT_NOT_FOUND: "AMC could not find this chat. Open the chat list again.",
  CHAT_BUSY: "A question is still open. Wait for its answer or stop it.",
  CHAT_CHANGED: "The chat changed. Open it again.",
  HISTORY_UNAVAILABLE: "AMC could not check the record. Start a new chat.",
  CHAT_FULL: "This chat is too long. Start a new one.",
  BUSY: "AMC is busy. Wait a moment and try again.",
  HELPER_UNAVAILABLE: "AMC could not start Codex. Open Codex and check your sign-in.",
  PERSON_ONLY: "Sign in to AMC on this computer. With several accounts, only an owner can use a helper.",
  SESSION_REQUIRED: "Sign in to AMC again.",
  INPUT_INVALID: "Check your question and try again. Send a long question in parts.",
  POLICY_BLOCKED: "A rule stopped this question. Ask an owner about the rules for this workspace."
};

export function programProblem({ code, message } = {}) {
  if (code === "POLICY_BLOCKED" && message) return message.replace(/^POLICY_BLOCKED: /, "");
  return Object.hasOwn(messages, code) ? messages[code] : "AMC could not confirm what happened. Check your chats before asking again.";
}

export const codex = programs => programs?.helpers?.find(row => row.id === "codex");
export const scope = programs => programs?.words?.scope || "Codex answers here. It cannot open your files from AMC.";

export function helperGroup(state, waiting = false) {
  const { programs, chat, files = [], folder, fail, sent } = state;
  if (fail || sent || chat?.task.helperId) return "";
  const { words, helpers, notice } = programs ?? {};
  const blocked = folder || files.length;
  if (state.can && ruled(state.can)) return html`<hr><h3 class="c-group">${words?.group || "Programs that work by themselves"}</h3>
    <p class="c-off">The rules of this workspace do not let your words go to a helper.</p>`;
  // Only Codex can answer here today. What the other programs wait for is for Pro.
  const row = item => item.id === "codex" && item.enabled && item.digest && !blocked
    ? line("computer", item.name, { act: "choose-helper", val: waiting ? "send" : "choose", cls: "u-way",
      text: chat ? "Start a new chat. Codex will not see this one." : words.payer })
    : [trustStep(item.reason)].map((step) => html`<p class="c-off${item.id !== "codex" && !step.asks && " pro"}"><strong>${item.name}</strong> ${step.words || scope(programs)}</p>${step.asks && trustButton()}`);
  return html`<hr><h3 class="c-group">${words?.group || "Programs that work by themselves"}</h3>${
    helpers?.length ? helpers.map(row) : html`<p class="c-off">${notice || "AMC could not check the helpers on this computer."}</p>${programs?.account && btn("Make an account", { act: "amc-account", val: "Use a helper" })}`}`;
}

export function reviewSheet(programs, { resume = false, prompt }, step = "ask") {
  const { words } = programs, row = codex(programs);
  const title = resume ? "Go on with Codex" : "Ask Codex";
  const action = step === "ask" ? title : step === "login" ? "Sign in with Codex" : "Check again";
  return html`<h2 tabindex="-1">${title}</h2>
    ${["warning", "history", "scope", "payer"].map(key => html`<p>${words[key]}</p>`)}
    <div class="pro c-program"><p>Company · ${row.company}</p><p>Program · <bdi>${row.path}</bdi></p>
      <p>Fingerprint · <code>${row.digest}</code></p></div>
    ${prompt && html`<p class="c-prompt"><bdi>${prompt}</bdi></p>`}
    ${step !== "ask" && html`<p role="status">${step === "login" ? programProblem({ code: "SIGN_IN_REQUIRED" }) : words.signIn}
      Codex opens its own sign-in. AMC does not see what you type there.</p>`}
    <div class="actions">${btn(action, { act: "confirm-helper", val: step, go: true })}${
      btn("Not now", { act: "amc-shut", quiet: true })}</div>`;
}
