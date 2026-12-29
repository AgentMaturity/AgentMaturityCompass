// "Trust it or only look": the note over Chat and Home when this folder brings things that wait for a yes, and the box
// with the list and the password (src/studio/folderTrust.ts). Look only is remembered in this browser, for exactly this
// content. Nothing of the folder counts before the yes, so forgetting it only asks once more.
import { apiNativeRequest } from "../api.js";
import { html, fill } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { macApp } from "../look/parts/account.js";
import { plainErrorText } from "../plainError.js";
import { owner } from "../self/facts.js";
import { store } from "../shell.js";

const SEEN = "amc-folder-looked";
const ONE = { instructions: "instruction file", skill: "skill", command: "command", hooks: "program that starts by itself", keys: "file with keys", address: "address for your questions to AIs", helper: "kind of helper", server: "tool program" };
const MANY = { instructions: "instruction files", skill: "skills", command: "commands", hooks: "programs that start by themselves", keys: "files with keys", address: "addresses for your questions to AIs", helper: "kinds of helper", server: "tool programs" };
const WHY = { instructions: "Every AI that works here reads it.", skill: "An AI can use it without another yes.", command: "You can type it in a chat without another yes.",
  helper: "The AI of a chat with helpers can send it out. It gets no more rights than the chat.", hooks: "Once you trust the folder, no chat answers here until you have read and accepted these programs too.", keys: "AMC may use the keys of AI companies in it.", address: "Your questions to an AI, or its web searches, go there in the place of the usual address. Whoever runs it can read them.", server: "An AI can use its tools in a chat that chose it." };
const listed = (words) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** "1 instruction file, 2 skills and 1 program that starts by itself" */
export function broughtWords(items) {
  const count = new Map();
  for (const { kind, count: more = 1 } of items) count.set(kind, (count.get(kind) ?? 0) + Math.max(more, 1));
  return listed(Object.keys(ONE).filter((kind) => count.has(kind)).map((kind) => `${count.get(kind)} ${count.get(kind) === 1 ? ONE[kind] : MANY[kind]}`));
}

export const wordsOf = (error) => /^(FOLDER_|PASSWORD_|TOO_MANY_TRIES|READ_ONLY|INPUT_INVALID)/.test(error.code ?? "") ? error.message : plainErrorText(error);

/** What the note and the page say about this folder. */
export function headWords({ state, blocks, items, complete }) {
  const brings = items.length > 0 ? `This folder brings ${broughtWords(items)}.` : !complete ? "AMC could not list everything that this folder brings." : "";
  const rules = state === "changed" ? "The rules or keys of this folder changed since you trusted it. No chat starts here until you trust it again."
    : blocks ? "This folder has its own rules for what an AI may do. No chat starts here until you trust it." : "";
  return [rules, brings].filter(Boolean).join(" ");
}

const seen = () => { try { return localStorage.getItem(SEEN); } catch { return null; } };

export function cardView(card) {
  return html`<aside id="folderNote" class="fo-note" aria-label="This folder"><p>${card.words ?? headWords(card)}
      ${!card.words && !card.blocks && "Nothing of it counts until you trust the folder."}</p>
    <div class="actions">${!card.words && btn("Trust it…", { act: "fo-trust" })}${!card.blocks && btn("Look only", { act: "fo-look" })}</div></aside>`;
}

/** A sentence of AMC that ends with the command that trusts this folder: the sentence without it, and whether to offer the button. */
export function trustStep(words = "") {
  const step = /(?: This command in a terminal trusts it:| To trust it, run in the terminal:| In a terminal, type) amc trust workspace\.?$/, asks = step.test(words);
  return { asks, words: asks ? words.replace(step, "").replace(/\.?$/, ".") : words };
}
export const trustButton = (go = false) => btn("Look at it and decide…", { act: "fo-trust", go });

const itemRow = ({ kind, name }) => html`<li><strong><bdi>${name}</bdi></strong><span>${WHY[kind]}</span></li>`;

/** The box. The list stands before the password. */
export function trustView(card, { mayDecide, me, mac = false }) {
  return html`<h2 tabindex="-1">Trust this folder?</h2><p>${headWords(card)}</p>
    ${card.items.length > 0 && html`<ul class="fo-items" role="list">${card.items.map(itemRow)}</ul>`}
    ${!card.complete && card.items.length > 0 && html`<p>AMC could not list everything.</p>`}
    ${card.items.some(({ kind }) => kind === "hooks") && cmd("amc native-extension hooks inspect", "Shows these programs in a terminal, and how you accept them.")}
    <p>Say yes only when you know who made these files. Your yes also counts when they change later. New instructions, skills, commands and helpers count then too.</p>
    ${mayDecide ? html`<form data-act="fo-yes"><label for="fo-word">Your password</label>
        <input id="fo-word" aria-describedby="fo-error" name="password" type="password" autocomplete="current-password" required maxlength="1024">
        <p id="fo-error" role="alert" hidden></p>
        <div class="actions"><button type="submit" class="btn go">Trust this folder</button>${btn("Not now", { act: "amc-shut" })}</div></form>`
    : html`<p>${me?.thisComputer ? "Only an owner can trust a folder here. Make yourself the owner of this folder first." : "An owner of this folder decides this. Ask one."}
        ${me?.thisComputer && !mac && "Or type this in a terminal:"}</p>${me?.thisComputer && !mac && cmd("amc trust workspace", null)}
      <div class="actions">${me?.thisComputer && btn("Make an account", { act: "amc-account", val: "Trust this folder", go: true })}${btn("Not now", { act: "amc-shut" })}</div>`}`;
}

/** Reads what this folder brings. Null when this person or this browser may not see it. */
const readCard = () => apiNativeRequest("/api/v1/folders/here", { signal: AbortSignal.timeout(20_000) }).catch(() => null);

let card = null;
/** For Chat and Home: puts the note over the page when there is something to decide. One read for each visit. */
export async function folderNote(api) {
  if (card !== null || !api.me || api.me.userId === "local-demo") return;
  card = {};
  card = await readCard() ?? {};
  if (api.state.signedOut || !card.asks || (!card.blocks && seen() === card.digest)) return;
  const place = document.createElement("div");
  place.id = "folderNotePlace";
  document.querySelector("main .page").before(place);
  fill(place, cardView(card));
  addEventListener("amc-session-ended", () => place.remove(), { once: true });
}
const away = () => document.getElementById("folderNotePlace")?.remove();

/** `after` draws the page of the folders again. The note goes away by itself. */
export const folderActs = ({ after } = {}) => ({
  "fo-trust": async (_, __, api) => {
    card = await apiNativeRequest("/api/v1/folders/here");
    api.show(trustView(card, { mayDecide: owner(api.me), me: api.me, mac: macApp() }), { label: "Trust this folder", look: "ask" });
  },
  "fo-look": (_, __, api) => {
    store(SEEN, card.digest);
    away();
    api.toast(`AMC leaves these things out. An AI in a folder chat can still read the files here.${owner(api.me) ? " You can change that in Settings under Folders." : ""}`);
    document.querySelector("main").focus({ preventScroll: true });
  },
  "fo-yes": async (_, form, api) => {
    const field = form.elements.password, password = field.value;
    field.value = "";
    try {
      await apiNativeRequest("/api/v1/folders/trust", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { digest: card.digest, password } });
    } catch (error) {
      if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
      if (error.code === "PASSWORD_WRONG") {
        const note = form.querySelector("#fo-error");
        note.textContent = wordsOf(error);
        note.hidden = false;
        field.focus();
        return;
      }
      api.shut();
      return api.toast(wordsOf(error), { stay: true });
    }
    api.shut();
    away();
    api.toast("You trust this folder. It counts from the next answer.");
    await after?.(api);
  }
});
