// Remarks on single lines of a change. They stay in this open page until the person puts them into the message field of the
// chat. AMC writes them down nowhere, and nothing goes to an AI before the person sends the question.
import { draft, keepDraft } from "../chat/bar.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { rowsOf } from "./lines.js";

export const MOST = 50, LONGEST = 20_000;
const BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const count = (list) => `${list.length} remark${list.length === 1 ? "" : "s"}`;
const lineIn = ({ side, line }) => `${side === "old" ? "old line" : "line"} ${line}`;

/** Where a remark stands: the place of the file in the list, the side and the number of the line. */
export const placeOf = (at, row) => row.now === null ? `${at}:old:${row.old}` : `${at}:now:${row.now}`;
function rowAt(files, place) {
  const [at, side, line] = place.split(":"), file = files[at];
  const row = file && rowsOf(file.text).find((one) => one[side] === Number(line));
  return row && { path: file.path, side, line: Number(line), words: row.words };
}
/** Is this line still the one that the remark is about? */
const stands = (files, { path, side, line, words }) => files.some((file) => file.path === path
  && rowsOf(file.text).some((row) => row[side] === line && row.words === words && (side === "now" || row.kind === "old")));

/** The words for the AI. Each line of a file begins with "| " and each line of a remark with "> ", so neither can pass for another remark. */
export function remarksText(list) {
  const part = ({ path, side, line, words, said }, at) => [
    `Remark ${at + 1} of ${list.length}`, `File: ${JSON.stringify(path)}`, `Line ${line}, ${side === "old" ? "as it was before. It is gone now." : "as it is now."}`,
    `| ${words.replace(new RegExp(BREAK, "g"), " ").slice(0, 500)}`, ...said.split(BREAK).map((one) => `> ${one}`)].join("\n");
  return [`I have ${count(list)} on lines of these changes.`, ...list.map(part)].join("\n\n");
}

/** The box in which a person writes. A remark that stands already comes back into the field. */
export const writeView = ({ path, side, line, words }, said, stood) => html`<h2 tabindex="-1">${stood ? "Your remark" : "A remark on this line"}</h2>
  <p><bdi>${path}</bdi>, ${lineIn({ side, line })}</p><pre class="h-quote">${words || " "}</pre>
  <form data-act="h-keep"><label for="h-words">What should the AI know or change here?</label>
    <textarea id="h-words" name="said" rows="4" maxlength="4000" required>${said}</textarea>
    <div class="actions"><button type="submit" class="btn go">Keep this remark</button>${stood ? btn("Remove it", { act: "h-drop", val: "" }) : btn("Not now", { act: "h-later" })}</div></form>`;

const saidRow = ({ said, id }, columns) => html`<td colspan="${columns}"><div><p>${said}</p>${btn(html`Remove<span class="sr"> this remark</span>`, { act: "h-drop", val: id, quiet: true })}</div></td>`;

const tray = (list) => list.length > 0 && html`<div class="h-tray" role="region" aria-label="Your remarks">${
  btn(`Put ${count(list)} into the chat`, { act: "h-put", go: true })}<p class="soft">Nothing is sent yet.</p></div>`;

/** Remarks whose line is not there any more. The person copies the words, or drops them. */
const goneView = (list) => list.length > 0 && html`<section class="h-gone" role="alert"><h2>The line changed</h2>
  <p>AMC does not put ${list.length === 1 ? "this remark" : "these remarks"} into the chat, because the line is not there any more.</p>
  <ul role="list">${list.map((one) => html`<li><p><bdi>${one.path}</bdi>, ${lineIn(one)}: <code>${one.words}</code></p><p>${one.said}</p>
    ${btn("Copy the remark", { act: "amc-copy", val: one.said, quiet: true })}${btn("Remove it", { act: "h-drop", val: one.id, quiet: true })}</li>`)}</ul></section>`;

/** `read(scope)` reads the list of one choice of the page again. */
export function remarks({ chat, read }) {
  let list = [], half = null, open = null, next = 1, signedIn = () => true;
  const fresh = () => list.filter(({ gone }) => !gone);
  const at = (one, scope) => list.find((other) => !other.gone && other.scope === scope && other.path === one.path && other.side === one.side && other.line === one.line);

  /** Puts the remarks under their lines, without drawing the page again. So the place in a long file stays. */
  function place({ state }) {
    if (state.data) list = list.map((one) => one.gone || one.scope !== state.scope || stands(state.data.files, one) ? one : { ...one, gone: true });
    for (const old of document.querySelectorAll("tr.h-said")) old.remove();
    for (const one of fresh().filter(({ scope }) => scope === state.scope)) {
      const file = state.data?.files.findIndex(({ path }) => path === one.path);
      const row = document.querySelector(`.h-plus[data-val="${file}:${one.side}:${one.line}"]`)?.closest("tr");
      if (!row) continue;
      const said = document.createElement("tr");
      said.className = "h-said";
      fill(said, saidRow(one, state.side ? 6 : 3));
      row.after(said);
    }
    for (const [id, view] of [["h-tray", tray(fresh())], ["h-gone", goneView(list.filter(({ gone }) => gone))]]) {
      const box = document.getElementById(id);
      if (box) fill(box, html`${view}`);
    }
  }

  const arrows = (event) => {
    const button = event.target.closest?.(".h-plus"), step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!button || !step) return;
    const all = [...button.closest("table").querySelectorAll(".h-plus")], to = all[all.indexOf(button) + step];
    event.preventDefault();
    if (!to) return;
    button.tabIndex = -1;
    to.tabIndex = 0;
    to.focus();
  };
  const typing = ({ target }) => { if (target.id === "h-words" && open) half = target.value.trim() ? { ...open, said: target.value } : null; };
  const leaving = (event) => { if (signedIn() && (list.length > 0 || half)) event.preventDefault(); };

  const begun = (one, scope) => half !== null && half.scope === scope && half.path === one.path && half.side === one.side && half.line === one.line;
  return {
    /** What a person would lose by leaving this page now, in words. "": nothing. */
    waits: () => fresh().length > 0 ? "Put your remarks into the chat first, or remove them."
      : list.length > 0 ? "The line of a remark changed. Copy the remark at the top of the page or remove it first."
        : half ? `You began a remark on ${lineIn(half)} of ${half.path}. Press the number of that line to finish it, or empty the field.` : "",
    mount(main, api) {
      signedIn = () => api.me !== null;
      place(api);
      main.addEventListener("keydown", arrows);
      document.addEventListener("input", typing);
      addEventListener("beforeunload", leaving);
      return () => { main.removeEventListener("keydown", arrows); document.removeEventListener("input", typing); removeEventListener("beforeunload", leaving); };
    },
    acts: {
      "h-line": (where, _, api) => {
        const { scope, data } = api.state, one = rowAt(data.files, where);
        if (!one) return;
        const stood = at(one, scope);
        open = { ...one, scope };
        api.show(writeView(one, begun(one, scope) ? half.said : stood?.said ?? "", Boolean(stood)), { label: "Your remark", look: "ask" });
        document.getElementById("h-words")?.focus();
      },
      "h-later": (_, __, api) => {
        api.shut();
        if (half) api.toast("AMC keeps your words while this page is open. Press the number of the line to go on.");
      },
      "h-keep": (_, form, api) => {
        const said = form.elements.said.value.trim(), one = open, stood = at(one, one.scope);
        if (!said) return;
        const kept = { ...one, said, id: stood?.id ?? String(next++) }, all = stood ? list.map((other) => other === stood ? kept : other) : [...list, kept];
        const now = all.filter(({ gone }) => !gone);
        if (now.length > MOST) return api.toast(`${MOST} remarks are the most. Put them into the chat first.`, { stay: true });
        if (remarksText(now).length > LONGEST) return api.toast("Your remarks are too long together. Shorten this one, or put the others into the chat first.", { stay: true });
        list = all;
        half = null;
        api.shut();
        place(api);
        api.say("Your remark stands under the line.");
      },
      "h-drop": (id, _, api) => {
        const one = id ? list.find((other) => other.id === id) : at(open, open.scope);
        list = list.filter((other) => other !== one);
        if (!id) { half = null; api.shut(); }
        place(api);
        api.say("The remark is gone.");
      },
      "h-put": async (_, __, api) => {
        api.say("One moment.");
        const seen = new Map();
        for (const scope of new Set(fresh().map((one) => one.scope))) seen.set(scope, await read(scope));
        const failed = [...seen.values()].find(({ data }) => !data);
        if (failed) return api.toast(failed.failure, { stay: true });
        list = list.map((one) => one.gone || stands(seen.get(one.scope).data.files, one) ? one : { ...one, gone: true });
        if (list.some(({ gone }) => gone)) {
          api.draw({ ...seen.get(api.state.scope), scope: api.state.scope });
          document.getElementById("h-gone")?.scrollIntoView({ block: "center" });
          return;
        }
        const page = location.pathname.replace(/\/changes(?:\.html)?$/, "/chat");
        keepDraft(chat, [draft(chat, page), remarksText(list)].filter(Boolean).join("\n\n"), page);
        [list, half] = [[], null];
        location.assign(`./chat${api.state.agent === "default" ? `?chat=${chat}` : `?${new URLSearchParams({ agent: api.state.agent, chat })}`}`);
      }
    }
  };
}
