// `/` in an empty message: what this chat can do, the questions that the person keeps, the skills, and what the tool programs
// offer. Every line of the first part is a press that also stands on the page.
import { html } from "../look/html.js";
import { line } from "../look/kit.js";
import { field, keepDraft, write } from "./bar.js";
import { questionLines } from "./keptQuestions.js";
import { canMove } from "./server.js";

/** The icon, the words, and what other programs call it. */
const HERE = {
  who: ["cloud", "Choose another AI", "model"],
  tune: ["sliders", "How the AI works here", "effort thinking settings config"],
  may: ["lock", "What the AI may use", "permissions tools web folder"],
  study: ["search", "Research a question", "research deep sources report"],
  picture: ["picture", "Make a picture", "image draw paint dall-e"],
  new: ["plus", "Start a new chat", "clear reset"],
  name: ["edit", "Give this chat another name", "rename title"],
  "save-chat": ["save", "Save this chat as a file", "export download"]
};
const inBar = (act) => document.querySelector(`.c-bar [data-act="${act}"]`);

function can(act, { chat, open }) {
  if (["who", "tune", "may"].includes(act)) return Boolean(inBar(act));
  if (act === "study" || act === "picture") return true;
  if (act === "new") return open !== "new";
  return Boolean(chat) && (act !== "name" || !chat.task.trial && canMove(chat.task));
}

const part = (title, lines) => lines.length > 0 && html`<section class="pop-lines c-part"><h3 class="c-group">${title}</h3>${lines}</section>`;

/** @param {object} skills the lines of the skills, which menus.js makes
 *  @param {object} programs the tool programs of this chat, whose prepared requests and pages open in their own box */
export const everything = (state, questions, skills, programs) => html`${
  part("In this chat", Object.keys(HERE).filter((act) => can(act, state)).map((act) =>
    line(HERE[act][0], act === "who" && !state.ai ? "Choose an AI" : HERE[act][1], { act: "slash", val: act, cls: "c-offer" })))}${
  part("Your questions", questionLines(questions))}${part("Skills", skills)}${part("From your tool programs", programs)}
  <p class="tiny" id="c-none" hidden>Nothing here has this name. Press Enter to write it as a message.</p>`;

/** The words under which a line is found: its own, and those of other programs. */
export const wordsOf = ({ textContent, dataset: { act, val } }) => `${textContent} ${act === "slash" ? HERE[val][2] : ""}`.toLowerCase();

/** Shuts the list and takes the sign out of the message. Then the press is the one of the page. */
export function leaveSlash(act, api) {
  api.shut();
  if (/^\/\S*$/.test(field()?.value ?? "")) {
    write("");
    keepDraft(api.state.open, "");
    api.set({ typed: "" });
  }
  return inBar(act) ?? undefined;
}
