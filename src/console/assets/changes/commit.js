// "Commit these files…" on the page Changes: the files with ticks, the words, and the password (src/toolhub/commitChange.ts).
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { wordsOf } from "./putBack.js";

const PATH = "/api/v1/changes/commit", MOMENT = 120_000;
const KIND = { new: "New", removed: "Removed", changed: "" };
const HOOKS = "This project runs its own checks before a commit. AMC does not start them. To run them, copy the command.";
const CLOSED = "This file usually holds keys, so it stays out.";
const FILTERED = "A filter of Git changes this file, as Git LFS does. To commit it, copy the command.";
const LOST = "AMC did not answer in time. The commit may be made. Open the list again to see.";

const quoted = (word) => /^[\w@%+=:,./-]+$/.test(word) && !word.startsWith("-") ? word : `'${word.replaceAll("'", "'\\''")}'`;
/** The same commit for a terminal, where the checks of the project and the key of the person count. As commitCommand in src/toolhub/personCommit.ts. */
export function commandOf(files, message, end) {
  const [first, ...rest] = message.trim().split("\n"), paths = (some) => some.map(({ path }) => quoted(path)).join(" ");
  const fresh = files.filter(({ kind }) => kind === "new");
  return `${fresh.length > 0 ? `git --literal-pathspecs add --intent-to-add -- ${paths(fresh)} && ` : ""}git --literal-pathspecs commit ${[first.trim(), rest.join("\n").trim(), end].filter(Boolean).map((part) => `-m ${quoted(part)}`).join(" ")} -- ${paths(files)}`;
}

/** The question of the chat, and the files under it. The person changes it as they like. */
export const messageOf = (first, files) => [first, files.map(({ path }) => `- ${path}`).join("\n")].filter(Boolean).join("\n\n");

/** Ticked at first: what this chat changed and AMC can commit. */
const suggested = ({ mine, closed, filtered }) => mine && !closed && !filtered;
const fileRow = (ticked) => ({ path, kind, closed, filtered }, at) => html`<li><label><input type="checkbox" name="file" value="${at}"${!closed && ticked(path) && html` checked`}${closed && html` disabled`}>
  <span><strong><bdi>${path}</bdi></strong>${(closed || filtered || KIND[kind]) && html`<span>${closed ? CLOSED : filtered ? FILTERED : KIND[kind]}</span>`}</span></label></li>`;

/** `kept`: the ticks and the words of this person from before, when the list opens again. */
export function commitView({ files, more, who, hooks, problem, first, end }, kept = null) {
  const ticks = kept?.paths ?? new Set(files.filter(suggested).map(({ path }) => path));
  const stops = problem && !problem.byHand;
  if (stops || files.length === 0) return html`<h2 tabindex="-1">Commit your change</h2>
    <p>${stops ? problem.words : "Nothing is open in this Git folder. Every change is in a commit."}</p>
    ${stops && problem.commands.map((command) => cmd(command, null))}
    <div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`;
  return html`<h2 tabindex="-1">Commit your change</h2>
    ${problem && html`<p>${problem.words}</p>`}
    <form data-act="h-commit-yes"><fieldset class="h-pick"><legend>Files in this commit</legend><ul role="list">${files.map(fileRow((path) => ticks.has(path)))}</ul></fieldset>
      ${more && html`<p class="soft">There are more files than AMC can list.</p>`}
      <label for="h-message">What did you change?</label>
      <textarea id="h-message" name="message" rows="5" maxlength="10000" required aria-describedby="h-end">${kept?.message ?? messageOf(first, files.filter(({ path }) => ticks.has(path)))}</textarea>
      <p class="soft" id="h-end">The first line is the title.${end && html` AMC adds at the end: <span class="h-end">${end}</span>`}</p>
      ${hooks && !problem && html`<p>${HOOKS}</p>`}
      ${!problem && html`<p>It is in the name of ${who.name} (${who.address}). Nothing is sent anywhere.</p>
        <label for="h-commit-word">Your password</label><input id="h-commit-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">`}
      <div class="actions">${!problem && html`<button type="submit" class="btn go">Make the commit</button>`}${btn("Copy the command", { act: "h-commit-copy", icon: "copy", go: Boolean(problem) })}${btn("Not now", { act: "amc-shut" })}</div>
      <p class="soft">Run a copied command in the folder of this chat.</p></form>`;
}

/** `reload` reads the list of the page again. */
export function commitActs({ chat, agent, reload }) {
  const which = { chat, ...(agent !== "default" && { agentId: agent }) };
  let plan = null, untouched = "", kept = null; // the ticks and the words stay until a commit is made
  const picked = (form) => [...form.querySelectorAll("[name=file]:checked")].map(({ value }) => plan.files[Number(value)]);
  const refused = (error, api) => {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    api.toast(wordsOf(error), { stay: true });
  };
  return {
    "h-commit": async (_, __, api) => {
      api.say("One moment.");
      try { plan = await apiNativeRequest(`${PATH}?${new URLSearchParams(which)}`, { signal: AbortSignal.timeout(MOMENT) }); } catch (error) { return refused(error, api); }
      // The files of this chat first.
      plan = { ...plan, files: [...plan.files.filter(({ mine }) => mine), ...plan.files.filter(({ mine }) => !mine)] };
      api.show(commitView(plan, kept), { label: "Commit your change", look: "ask" });
      const form = document.querySelector('[data-act="h-commit-yes"]');
      untouched = messageOf(plan.first, form ? picked(form) : []);
      // Until the person writes something of their own, the list in the message follows the ticks.
      form?.addEventListener("change", ({ target }) => {
        if (target.name !== "file" || form.elements.message.value !== untouched) return;
        form.elements.message.value = untouched = messageOf(plan.first, picked(form));
      });
      for (const change of ["input", "change"]) form?.addEventListener(change, () => {
        const { value } = form.elements.message;
        kept = { paths: new Set(picked(form).map(({ path }) => path)), message: value === untouched ? null : value };
      });
    },
    "h-commit-copy": (_, button, api) => {
      const form = button.closest("form"), files = picked(form), message = form.elements.message.value;
      if (files.length === 0 || !message.trim()) return api.toast(files.length === 0 ? "Choose at least one file." : "Write what you changed.", { stay: true });
      return api.copy(commandOf(files, message, plan.end), { button });
    },
    "h-commit-yes": async (_, form, api) => {
      if (plan.problem) return;
      const field = form.elements.password, password = field.value, files = picked(form);
      if (files.length === 0) return api.toast("Choose at least one file.", { stay: true });
      const own = files.find(({ filtered }) => filtered);
      if (own) return api.toast(`${own.path}: ${FILTERED}`, { stay: true });
      field.value = "";
      let made;
      try {
        made = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(MOMENT),
          body: { ...which, message: form.elements.message.value, password, files: files.map(({ path, mark }) => ({ path, mark })) } });
      } catch (error) {
        if (typeof error.status !== "number") {
          api.shut();
          return api.toast(LOST, { stay: true });
        }
        field.focus();
        return refused(error, api);
      }
      kept = null;
      api.shut();
      api.toast("The commit is made."); // in place of an earlier refusal
      api.draw({ ...await reload(), done: null, made });
    }
  };
}
