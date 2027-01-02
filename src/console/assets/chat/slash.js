// `/` in an empty message: what this chat can do, the eight products of AMC and A4, the questions that the person keeps, the skills, what the tool programs offer,
// and the places of AMC that do what other programs do behind such a sign. Every line of the first part is a press that also
// stands on the page.
import { openFind } from "../look/find.js";
import { helpActs } from "../look/help.js";
import { html } from "../look/html.js";
import { line } from "../look/kit.js";
import { OTHER_NAMES, isCalled } from "../look/otherNames.js";
import { canAside } from "./aside.js";
import { field, keepDraft, write } from "./bar.js";
import { questionLines } from "./keptQuestions.js";
import { now } from "./flow.js";
import { controls } from "./record.js";
import { canMove } from "./server.js";
import { canRecap } from "./stands.js";
import { canShorten } from "./shorten.js";
import { SURFACES, surfaceOf } from "./surfaces/words.js";
import { over } from "./turns.js";
import { changesLink } from "./workView.js";

/** The icon, the words, and what other programs call it. */
export const HERE = {
  who: ["cloud", "Choose another AI", "model models scoped-models"],
  way: ["list", "Way of working", "plan mode approvals"],
  tune: ["sliders", "How the AI works here", "effort thinking style output-style personality fast"],
  may: ["lock", "What the AI may use", "permissions tools web folder mcp"],
  "copy-folder": ["copy", "Work in a copy of the folder", "worktree worktrees"],
  aside: ["chat", "Ask something aside", "btw side question"],
  "find-words": ["search", "Find words in this chat", "find search"],
  stands: ["list", "Where the work stands", "recap status summary catch up"],
  goal: ["check", "Work until the checks pass", "goal until loop ralph rounds"],
  every: ["retry", "Ask the same again and again", "every loop repeat"],
  study: ["search", "Research a question", "research deep sources report"],
  picture: ["picture", "Make a picture", "image draw paint dall-e"],
  new: ["plus", "Start a new chat", "clear reset new"],
  shorten: ["memory", "Shorten this chat", "compact compress context summarize"],
  language: ["globe", "The answer in another language", "translate translation language"],
  fork: ["copy", "New chat from here", "fork branch clone"],
  name: ["edit", "Give this chat another name", "rename name title"],
  "save-chat": ["save", "Save this chat as a file", "export download copy share"]
};
const inBar = (act) => document.querySelector(`.c-bar [data-act="${act}"]`);

function can(act, state) {
  const { chat, open, readOnly } = state;
  if (["who", "way", "tune", "may"].includes(act)) return Boolean(inBar(act));
  if (act === "copy-folder") return !chat && !readOnly && Boolean(inBar("may")) && Boolean(state.can?.scope?.ready) && !state.can.demo;
  if (act === "every" || act === "goal") return Boolean(state.ai) && !state.ai.helperId && !state.readOnly;
  if (act === "study" || act === "picture") return true;
  if (act === "aside") return canAside(now(state));
  if (act === "find-words") return Boolean(chat);
  if (act === "stands") return canRecap(state);
  if (act === "language") { const { task, turns, busy } = now(state); return Boolean(turns.at(-1)?.say) && !busy && !readOnly && !over(task); }
  if (act === "new") return open !== "new";
  if (act === "shorten") return canShorten({ readOnly }, chat?.task);
  if (act === "fork") return controls(now(state)).some(([name]) => name === act);
  return Boolean(chat) && (act !== "name" || !chat.task.trial && canMove(chat.task));
}

/** What this chat can do now, for the list and for Find. */
export const hereNow = (state) => Object.keys(HERE).filter((act) => can(act, state));

const part = (title, lines) => lines.length > 0 && html`<section class="pop-lines c-part"><h3 class="c-group">${title}</h3>${lines}</section>`;

/** @param {object} skills the lines of the skills, which menus.js makes
 *  @param {object} programs the tool programs of this chat, whose prepared requests and pages open in their own box */
export const everything = (state, questions, skills, programs) => html`${
  part("In this chat", hereNow(state).map((act) =>
    line(HERE[act][0], act === "who" && !state.ai ? "Choose an AI" : HERE[act][1], { act: "slash", val: act, cls: "c-offer" })))}${
  part("AMC", SURFACES.map(({ id, icon, name, asks }) => line(icon, name, { act: "surface", val: id, text: asks, cls: "c-offer" })))}${
  part("Your questions", questionLines(questions))}${part("Skills", skills)}${part("From your tool programs", programs)}${
  part("Elsewhere in AMC", OTHER_NAMES.map(({ icon, name, text }, at) => line(icon, name, { act: "elsewhere", val: at, text, cls: "c-offer" })))}
  <p class="tiny" id="c-none" hidden>Nothing here has this name. Press Enter to go back to your words.</p>`;

const others = ({ dataset: { act, val } }) => act === "slash" ? HERE[val][2] : act === "surface" ? val : act === "elsewhere" ? `${OTHER_NAMES[val].also} ${OTHER_NAMES[val].slash ?? ""}` : "";
/** Words that find a product and do not take Enter from a line that is called exactly so. */
const near = ({ dataset: { act, val } }) => act === "surface" ? surfaceOf(val).also : "";
/** The words under which a line is found: its own, and those of other programs. */
export const wordsOf = (offered) => `${offered.textContent} ${others(offered)} ${near(offered)}`.toLowerCase();
/** The line that Enter takes: a skill with this name, then what another program calls exactly this, then a skill that begins so. */
export const bestOf = (offered, wanted) => {
  const skill = (fits) => offered.find(({ dataset: { act, val } }) => act === "skill" && fits(val));
  return wanted && (skill((name) => name === wanted) ?? offered.find((one) => isCalled(others(one), wanted)) ?? skill((name) => name.startsWith(wanted))) || offered[0];
};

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

/** A place of AMC outside this chat. The page Changes opens with this chat when it works in a folder. */
export function elsewhere(at, _, api) {
  const { to, act } = OTHER_NAMES[at], task = api.state.chat?.task;
  leaveSlash("", api);
  if (act === "find") return openFind({ me: api.me, state: api.state });
  if (act === "help") return helpActs["amc-help"](undefined, undefined, api);
  return location.assign(to === "./changes" && task?.tools === "workspace" ? changesLink(task) : to);
}
