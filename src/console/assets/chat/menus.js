// The small boxes around the message bar: who answers, what the AI may use, and what goes along with the words.
import { isPdf, readNativeTextAttachment } from "../nativeTaskSubmission.js";
import { bookmark } from "../look/boxes.js";
import { unavailable, whyRefused } from "../look/parts/aiRules.js";
import { html } from "../look/html.js";
import { needle } from "../look/icons.js";
import { btn, line } from "../look/kit.js";
import { owner } from "../self/facts.js";
import {
  COMPANIES, PLAN, PROGRAMS, SMALL, calledOf, companyOf, forNew, houseName, known, madeUp, modelOf, nameOf, noPdf, offerOf, onThisComputer, PDF, pdfAsWords, pickName, readsPdf, remember, same, sees, stays, staysHere
} from "./ais.js";
import { allowed, bringWords, field, keepDraft, write } from "./bar.js";
import { again, lastQuestion, question } from "./ask.js";
import { canAside } from "./aside.js";
import { inMenu, now, openChat } from "./flow.js";
import { canMove, modelsOf, setups, skills } from "./server.js";
import { acts as offerActs, offerLines } from "./offers.js";
import { programsLine } from "./servers.js";
import { staying } from "./kept.js";
import { fitPictures, readMedia } from "./pictures.js";
import { blankLeft, ownQuestions, questionLines } from "./keptQuestions.js";
import { aboutScans, OFFICE, isOffice, readOfficeFile, readPdfs } from "./officeFile.js";
import { helperGroup, scope } from "./programView.js";
import { fillYours, yourAgents } from "./a4/yours.js";
import { everything } from "./slash.js";
import { costOf, factsLine, pricesNote } from "./aiFacts.js";
import { acts as usualActs, usualLine } from "./usual.js";
import { audio, checkWeb, folderOptions, inKB, usualWeb, webAccess, webFor, workingRules } from "./setup.js";
import { setupLines, takeSetup } from "./setups.js";
import { choseFolder, startWith } from "./start.js";
import { fitTo, fixed } from "./tune.js";
import { acts as webActs, changeWeb } from "./web.js";
import { along, startsOver } from "./turns.js";

/* ---- a box beside the button that opened it ---- */

/** A button of the row under the field that has no room now stands in "More". A box, and later the focus, goes there. */
export const inRow = (button) => (button?.matches(".c-tools > *") && button.getClientRects().length === 0 ? document.querySelector(".c-more") : button);

let anchor = () => undefined;
/** The page can be drawn anew behind an open box. Its button is then another element, and the box holds on to that one. */
export function hold() {
  for (const old of document.querySelectorAll("[data-near]")) delete old.dataset.near;
  const button = anchor();
  if (button) button.dataset.near = "";
}
export function menu({ show }, button, title, content, look = "", named = false) {
  if (!button?.closest("#pop")) anchor = bookmark(inRow(button)); // a box that a line of a box opens stands at the same place
  hold();
  show(html`<h2 class="menu-head" tabindex="-1"${named && html` data-named`}>${title}</h2>${content}`, { label: title, look: `menu c-pop ${look}` });
}

/** What has no room in the row under the field now (look/parts/bar.css). */
function rest(_, button, api) {
  const view = now(api.state), use = allowed(view), tune = document.querySelector('.c-tools > [data-act="tune"]');
  menu(api, button, "More", html`${line(use.icon, use.name, { act: "may", text: "What the AI may use in this chat" })}${
    inRow(tune) !== tune && line("sliders", "How the AI works in this chat", { act: "tune", text: view.level })}<button type="button" data-act="surfaces">${
    needle(23)}<span><strong>AMC’s own tools</strong></span></button>`);
}

/* ---- who answers ---- */

/** The AIs that stand in the open box, in their order: a press names one by its number. And what happens with that one. */
let offered = [], picked = take;
const offer = (ai, now) => {
  offered.push(ai);
  return line(madeUp(ai) ? "eye" : onThisComputer(ai) ? "computer" : "cloud", pickName(ai), {
    act: "take", val: offered.length - 1, text: html`${calledOf(ai) && `${modelOf(ai)} · `}${whereTo(ai)}${factsLine(ai)}`, on: now ? same(ai, now) : undefined
  });
};
function whereTo(ai) {
  if (madeUp(ai)) return "No AI runs. AMC makes up the answers.";
  if (stays(ai)) return "Free. Your words stay on this computer";
  if (ai.provider === PLAN) return "Uses your ChatGPT plan. Your words go to OpenAI";
  if (!onThisComputer(ai)) return `Your words go to ${companyOf(ai)}`;
  return ai.leaves ? `Your words go to the cloud of ${companyOf(ai)}` : `On this computer, in ${companyOf(ai)}`;
}

/** The small AI of the Mac app. It needs no choice of a model, so it stands in the list by itself. */
const small = (can) => (offerOf(can, { provider: SMALL })?.models ?? []).map(({ id, name }) =>
  ({ provider: SMALL, model: id, name, leaves: false, pictures: false }));
const houseOf = (provider) => (provider === PLAN ? "your ChatGPT plan" : houseName({ provider }));

/** The AIs of the menu, then a way to the others of the same companies. The one that answers now has a mark. */
export function choices({ can, ai: now }, { without, pick = take } = {}) {
  offered = [];
  picked = pick;
  const listed = inMenu(can, without, without ?? now), here = !without && now && !listed.some((one) => same(one, now)) && !madeUp(now) && now.model && !now.helperId;
  const known = here ? [...listed, now] : listed, own = small(can).filter((ai) => !offerOf(can, ai)?.refused && !known.some((one) => same(one, ai)));
  const ais = [...known, ...own].filter((ai) => !without || !same(ai, without));
  const more = can.providers.filter(p => !p.refused).filter(({ id, credential }, _, open) => id === PLAN || (Object.hasOwn(COMPANIES, id) && credential?.configured)
    || (id === "openai-responses" && credential?.configured && !open.some((one) => one.id === "openai" && one.credential?.configured)) // the list of OpenAI holds the same AIs
    || (Object.hasOwn(PROGRAMS, id) && [...ais, ...(without ? [without] : [])].some(({ provider }) => provider === id)));
  return html`${unavailable(can)}${ais.map((ai) => offer({ ...ai, cost: ai.cost ?? costOf(can, ai) }, without ? null : now))}${more.length > 0 && html`<hr>`}${more.map(({ id }) =>
    line("list", id === "openai-responses" ? "OpenAI Responses" : `All AIs of ${houseOf(id)}`, { act: "models", val: id }))}`;
}

export const anotherAi = (act) => line("plus", "Connect another AI", { act, text: "A key, or an AI on this computer" });

async function who(_, button, api) {
  if (api.state.can.demo) {
    offered = [];
    picked = take;
    return menu(api, button, "Which AI should answer?", html`${offer(api.state.ai, api.state.ai)}<hr>${
      line("connections", "Use AMC for real", { act: "amc-real", text: "Then Claude, GPT or an AI on this computer can answer." })}`, "c-right");
  }
  const signed = await setups();
  menu(api, button, "Which AI should answer?", html`<h3 class="c-group">AIs that AMC asks</h3>${choices(api.state)}${usualLine(api.state)}${setupLines(signed, now(api.state))}${yourAgents}${helperGroup(api.state)}<hr>${anotherAi("ways")}`, "c-right");
  return fillYours(api);
}

/** Every AI of one company or one program. A long list gets a field that finds a name. */
async function models(provider, _, api) {
  const rule = offerOf(api.state.can, { provider });
  if (rule?.refused) return api.toast(whyRefused(rule));
  const title = `Which AI of ${houseOf(provider)}?`, head = html`<h2 class="menu-head" tabindex="-1">${title}</h2>`;
  const look = { label: title, look: "menu c-pop c-right" };
  offered = [];
  let found;
  try {
    found = await modelsOf(provider);
  } catch (error) {
    if (error?.status === 401 || !error?.status) throw error;
    return api.show(html`${head}${nameField(provider)}`, look);
  }
  const { ai } = api.state, first = ({ id }) => id !== found.suggested;
  const all = [...found.models].sort((one, two) => first(one) - first(two));
  api.show(html`${head}${all.length > 12 && seekField()}${all.map(({ id, ...facts }) =>
    offer(forNew(api.state.can, { leaves: null, pictures: null, ...facts, provider, model: id }, ai), ai))}${pricesNote(all)}`, look);
}

/** Filters the lines below it (`seek` in chat.js). `skill`: the letters after a slash. */
export const seekField = (skill) => html`<input type="search" data-seek="${skill === undefined ? "name" : "skill"}" value="${skill ?? ""}"
  placeholder="${skill === undefined ? "Find a name" : "Find it by name"}" aria-label="Find a name" autocomplete="off" spellcheck="false" autofocus>`;

const nameField = (provider) => html`<form class="c-name" data-act="named" data-val="${provider}">
  <label for="c-model">Type the name of the AI, as ${companyOf({ provider })} writes it.</label>
  <input id="c-model" required maxlength="200" autocomplete="off" spellcheck="false" pattern="[a-zA-Z0-9][a-zA-Z0-9.\\/:_+@\\-]*">${
    btn("Take this one", { act: "named", val: provider })}</form>`;

function named(provider, _, api) {
  const box = document.getElementById("c-model");
  if (!box.reportValidity()) return undefined;
  const ai = forNew(api.state.can, known({ provider, model: box.value.trim() }), api.state.ai);
  return picked(api, known(ai));
}

/** True when every answer so far came from a program on this computer. */
const stayedHere = ({ turns }) => turns.every(({ provider }) => !provider || onThisComputer({ provider }));

/** One honest sentence when a chat that no company got until now would go to one. Else nothing. */
export function leavesNow({ turns }, ai) {
  if (!stayedHere({ turns }) || staysHere(ai)) return "";
  if (turns.every(turn => turn.provider === ai.provider &&
    (turn.leaves === undefined ? known(turn).leaves : turn.leaves) === (ai.leaves ?? null))) return "";
  return turns.every((turn) => !turn.provider || stays(known(turn))) ? "So far this chat never left this computer."
    : "So far no company got this chat from AMC.";
}

/**
 * Another AI goes on. In a new chat that is all. In an open one the new AI gets the whole chat, so the person hears it
 * before, and is asked when the chat never went to a company until now.
 */
export async function take(api, ai) {
  const rule = offerOf(api.state.can, ai);
  if (rule?.refused) return api.toast(whyRefused(rule));
  const view = now(api.state), { task, fail } = view, was = task && known(task), bound = view.folder && noFolder(api.state, ai);
  const access = webAccess(view.can, ai);
  if (view.web && (task ? !access.available || access.service && !same(ai, was) : fail && !access.available)) {
    offered = [ai];
    return api.ask("Start a new chat", `${access.text} ${access.service ? `${nameOf(ai)} does not see what was said here.` : "The new chat will use Only this chat."}`,
      btn("Start a new chat", { act: "take-new", val: 0 }));
  }
  if ((!task && !fail) || same(ai, was ?? fail.ai)) return goOnWith(api, ai, "");
  offered = [ai];
  if (fail && startsOver(view, ai)) {
    const source = was ?? fail.ai;
    if (!leavesNow({ turns: [source] }, ai)) return goOnWith(api, ai, "");
    return api.ask(`Your question goes to ${companyOf(ai)}`,
      `If you continue, ${companyOf(ai)} gets your question and any files you added.`,
      html`${btn(`Ask ${nameOf(ai)}`, { act: "take-all", val: 0 })}${btn("Not now", { act: "amc-shut", quiet: true })}`);
  }
  const alone = btn(`Start a new chat with ${nameOf(ai)}`, { act: "take-new", val: 0 });
  if (view.canCopyChat === false || !canMove(task) || bound) {
    return api.ask(`${nameOf(ai)} starts with a new chat`,
      `${bound ? `${nameOf(ai)} cannot use a folder. ` : ""}This chat stays with ${nameOf(was)}. ${nameOf(ai)} does not see what was said here.`, alone);
  }
  const so = leavesNow(view, ai), goes = goesTo(view, ai);
  if (so || goes === "written") {
    const what = goes === "whole" ? "every word of it and all its steps, with the text of every file that was read" : "every word of it";
    return api.ask(so ? `The whole chat goes to ${companyOf(ai)}` : `${nameOf(ai)} gets the words of this chat`,
      `${so && `${so} If ${nameOf(ai)} goes on, ${companyOf(ai)} gets ${what}. `}${goes === "written" ? STEPS_STAY : ""}`,
      html`${btn(`Go on with ${nameOf(ai)}`, { act: "take-all", val: 0 })}${alone}`);
  }
  return moveOn(api, ai);
}

const STEPS_STAY = "The steps stay in this chat, with what the AI read, and so do pictures. The text of a file that you attached is a part of your message, so it goes along. This chat stays in your list.";
/** What the new AI gets. A question that failed before the AI took a step is asked again, so it is not copied. */
const goesTo = (view, ai) => along(view, ai, view.fail ? view.turns.at(-1).n - 1 : undefined);

const moveOn = (api, ai) => goOnWith(api, ai, `From here ${nameOf(ai)} answers. ${
  stays(ai) ? "The chat stays on this computer." : `${companyOf(ai)} gets the chat up to this point${goesTo(now(api.state), ai) === "whole" ? ", with all its steps" : ""}.`}`);

/** The choice counts from the next question on. When the last one failed, the new AI answers that one at once. */
async function goOnWith(api, ai, next) {
  api.shut();
  remember(ai, !api.state.chat);
  checkWeb(api, ai);
  if (api.state.without && !api.state.chat) api.set(startWith(api.state, ai));
  else if (noFolder(api.state, ai)) api.set({ folder: null, settings: staying(api.state.settings) });
  if (api.state.fail) return againWith(api, ai);
  api.draw({ ai, next, fresh: false, setup: null });
  field()?.focus();
  return fitTo(api, ai);
}

/** A question with a PDF failed, and this AI gets only its words: the question waits in the field until the person has seen them. */
function againWith(api, ai) {
  const { text, files } = question(api);
  if (!files.some(({ mimeType }) => mimeType === PDF) || !pdfAsWords(api.state.can, ai)) return again(api, ai);
  api.draw({ ai, sent: null, fail: null, files });
  write(text);
  keepDraft(api.state.open, text);
  return api.toast(`${nameOf(ai)} gets only the words of a PDF. Look at them, then send your question again.`, { stay: true });
}

/** Opens a new chat with "Only this chat" and nothing else that this window kept for one. `text` goes into its field, before
 *  words that wait there. False when AMC could not open it now. */
export async function plainChat(api, more, text) {
  await openChat(api, "new");
  if (api.state.open !== "new" || api.state.chat || api.state.sent || api.state.pending || api.state.signedOut) return false;
  api.draw({ web: false, folder: null, work: false, way: undefined, without: false, settings: {}, tune: {}, servers: null, notice: "", ...more });
  if (!text) return true;
  const typed = [text, field()?.value].filter(Boolean).join("\n\n");
  write(typed);
  keepDraft("new", typed);
  return true;
}

async function takeNew(index, _, api) {
  const { web } = api.state, ai = remember(offered[index]), { text, files } = api.state.fail ? question(api) : { text: "", files: [] };
  api.shut();
  const first = startWith(api.state, ai);
  if (!await plainChat(api, { ai, files, ...first, web: !first.folder && (webFor(api.state.can, ai, Boolean(web)) || usualWeb(api.state.can, ai)) }, text)) return;
  field()?.focus();
}

/* ---- what the AI may use ---- */

/** The small AI and a ChatGPT plan answer words only. */
const noFolder = ({ can }, ai) => offerOf(can, ai)?.tools === false;
/** Why nobody can choose the folder now. The server puts what an owner has to do behind "run: ". */
export const notReady = ({ can, ai }) => {
  const { ready, message = "" } = can.scope;
  if (ready && !ai) return "Choose an AI to see if it can use a folder.";
  if (ready) return `${nameOf(ai)} cannot use a folder. An AI with a key can.`;
  if (message.includes("amc firewall enable")) return "Folder access is off.";
  if (message === can.scope.planned?.message) return message; // its Setup leaves no folder
  const [, command] = /run: (.+)$/.exec(message) ?? [];
  return command ? `Not switched on yet. An owner can do it in the terminal: ${command}`
    : "The folder is not ready to be used right now.";
};

function may(_, button, api) {
  const view = now(api.state), { can, chat, ai, web, folder } = view, access = webAccess(can, ai, view);
  const ready = !can.demo && can.scope.ready && !(ai && noFolder(api.state, ai));
  const why = view.folder && chat ? "This chat works in a folder. Start a new chat for the web." : chat && access.service && !web ? "The web needs a chat of its own with this AI." : chat ? fixed(view, true) : "", locked = Boolean(why || view.pending || view.waits);
  const takes = Boolean(chat) && !folder && !view.work && ready; // it began without the folder
  const accessHere = can.earlier ?? can.stricter ?? (takes ? "" : "The AI reads the files of this workspace. It asks you before it changes one.");
  menu(api, button, "What may it use in this chat?", html`
    ${line("chat", view.mcp.names.length > 0 ? "No folder" : "Only this chat", { act: "use", val: "chat", on: !folder && !web, off: locked,
      text: "The AI gets this chat. AMC opens no folder for it." })}
    ${access.place && owner(api.me) ? line("globe", "The web", { to: access.place, text: `${access.text.split(" An owner ")[0]} Press here to choose who searches.` })
    : line("globe", "The web", { act: "use", val: "web", on: web, off: locked || !access.available, text: access.text })}
    ${line("folder", "A folder", { act: takes ? "new-access" : "use", val: "folder", on: Boolean(folder) && !view.folderCopy, off: !takes && (Boolean(chat) || locked) || !ready,
      text: ready ? [api.me?.thisComputer && "This needs an account.", accessHere, takes && "A chat keeps what it began with. Press here to take your words into a new chat with the folder."].filter(Boolean).join(" ") : notReady(api.state) })}
    ${line("copy", "A copy of the folder", { act: "copy-folder", on: Boolean(view.folderCopy), off: Boolean(chat) || locked || !ready,
      text: view.task?.copyGone ? `The copy ${view.folderCopy} is gone, so this chat cannot go on.` : view.folderCopy ? `The AI works in ${view.folderCopy}. Your files stay as they are.` : can.earlier ?? can.stricter ?? "The AI works in a copy of its own. Your files stay as they are until you take its changes over." })}
    ${programsLine(view)}
    ${why && html`<p class="c-why">${why}</p>`}${(chat || locked) && btn("Start a new chat", { act: "new-access" })}
    ${workingRules(api.state, ready)}${(folder || view.work) && folderOptions(view)}`);
}

/** Keep the unsent words when the person starts over to change access. "folder": the new chat has the folder, and with an empty field the last question goes along. */
async function newAccess(what, __, api) {
  const { open, ai, chat } = api.state, typed = field()?.value, asked = what === "folder" && !typed && chat && now(api.state).turns.length > 0 ? question(api) : null;
  const value = typed || asked?.text, files = asked ? asked.files : api.state.files;
  api.shut();
  await openChat(api, "new");
  if (api.state.open !== "new" || api.state.chat || api.state.sent || api.state.pending || api.state.signedOut) return;
  const first = startWith(api.state, ai);
  api.draw({ ai, ...first, web: !first.folder && webFor(api.state.can, ai, api.state.web !== false) });
  if (value) {
    keepDraft(open, "");
    bringWords(api, value);
  }
  if (files.length > 0) api.draw({ files });
  if (what === "folder") return use(what, null, api);
  field()?.focus();
}

/** `copy`: the name of the copy of the folder that the chat works in (copyFolder.js). */
export function use(what, _, api, copy) {
  const view = now(api.state), web = what === "web", folder = what === "folder" ? view.can.scope.digest : null;
  api.shut();
  if (view.chat) return folder || view.pending || view.waits ? undefined : changeWeb(api, web);
  if (view.pending || view.waits || web && !webAccess(view.can, view.ai).available) return undefined;
  if (!copy) choseFolder(Boolean(folder));
  const plain = { without: false, notice: "" }; // what stood there was about the place before
  if (Boolean(folder) === Boolean(view.folder) && web === view.web && copy === view.folderCopy) return void api.set({ web, ...plain }); // chosen now, not only usual
  const setup = folder && api.state.setup?.tools === "workspace" ? api.state.setup : null; // it says that it works with files, not where
  api.draw({ web, folder, setup, ...plain, settings: copy ? { ...staying(api.state.settings), folderCopy: copy } : staying(api.state.settings, view.folderCopy ? null : folder), work: Boolean(folder) || api.state.work });
  const url = new URL(location.href);
  if (folder) url.searchParams.set("folder", "1");
  else url.searchParams.delete("folder");
  history.replaceState(history.state, "", url);
  field().focus();
  return view.ai && fitTo(api, view.ai); // some AIs think only with a folder
}

/* ---- what goes along with the words ---- */

const TEXTS = ".txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.yaml,.yml,.log,.xml,.html,.css,.js,.mjs,.cjs,.ts,.tsx,.jsx,.py,.rs,.go,.java,.sh,.sql,.toml,.ini";
const pictures = ({ can, ai }) => sees(can, ai);

/** OpenAI makes a picture only with a key of its own (newPicture.js). */
export const hasPictureKey = ({ can }) => can?.providers?.some(({ id, credential }) => id === "openai" && credential?.configured) === true;

async function add(_, button, api) {
  const typed = () => /^\/(\S*)$/.exec(field()?.value ?? ""), sign = typed();
  if (!sign && api.state.settings?.detached) return api.toast("Background work takes text only.");
  if (api.state.ai?.helperId) return api.toast(scope(api.state.programs));
  const { ai } = api.state, [list, questions] = await Promise.all([skills(), ownQuestions()]), takes = pictures(api.state).length > 0, reads = readsPdf(api.state.can, ai), words = pdfAsWords(api.state.can, ai);
  const why = takes ? "Up to twenty in one message. AMC makes a large one smaller" : ai ? `${nameOf(ai)} cannot see pictures` : "Choose an AI first";
  const cards = list.map(({ name, about, hint }) => line("memory", name, { act: "skill", val: name, text: hint ? html`${about} <span class="mono">${hint}</span>` : about }));
  if (sign) {
    const slash = typed();
    if (!slash) return undefined; // the person wrote on, so this is a message that begins with the sign
    menu(api, button, "What do you want to do?", html`${seekField(slash[1])}${everything(api.state, questions, cards, offerLines(api))}`);
    const box = document.querySelector("dialog [data-seek]");
    box?.setSelectionRange(box.value.length, box.value.length); // the person goes on writing behind these letters
    box?.dispatchEvent(new Event("input", { bubbles: true }));
    return undefined;
  }
  const theirs = offerLines(api);
  menu(api, button, "Add to your message", html`
    ${line("file", "A file", { act: "pick", val: "file", text: `Text, Word, Excel, PowerPoint or code, up to ${inKB(api.state.can.limits.maxPromptBytes)} of words` })}
    ${line("picture", "A picture", { act: "pick", val: "picture", off: !takes, text: why })}
    ${line("file", "A PDF", { act: "pick", val: "pdf", off: !reads && !words, text: reads || words ? `${words ? "Only its words go along, up" : "Up"} to ${inKB(offerOf(api.state.can, ai).input.maxImagesBytes)}` : ai ? noPdf(api.state.can, ai) : "Choose an AI first" })}
    ${line("folder", "A file of the folder", { act: "at-list", text: "Its name goes into your message" })}
    ${line("search", "Research a question", { act: "study", text: "A plan, many sources, and a report" })}
    ${canAside(now(api.state)) && line("chat", "Ask something aside", { act: "aside", text: "It stays out of this chat" })}
    ${hasPictureKey(api.state) && line("picture", "Make a picture", { act: "picture", text: "OpenAI makes it with your key" })}
    ${audio(api.state) && line("file", "WAV audio", { act: "pick", val: "audio" })}
    ${questions.length > 0 && html`<h2 class="menu-head">Your questions</h2>${questionLines(questions)}`}
    ${cards.length > 0 && html`<h2 class="menu-head">A skill</h2>${cards}`}
    ${theirs.length > 0 && html`<h2 class="menu-head">From your tool programs</h2>${theirs}`}`);
  return undefined;
}

function pick(kind, _, api) {
  const input = document.getElementById("c-file");
  // AMC makes a JPEG of a kind of picture that the AI does not take.
  input.accept = kind === "picture" ? "image/*" : kind === "pdf" ? ".pdf" : kind === "audio" ? "audio/wav" : `${TEXTS},${OFFICE}`;
  api.shut();
  input.click();
}

let reading = null; // the files that AMC still reads or makes smaller. It gives why one of them does not go along, or ""
let waits = null; // { open, aimed }: the press that waits for them, for which words and which AI
const SOON = 300; // milliseconds: a small file is read before anybody sees a line about it

/** The line in the message bar of a chat while AMC reads files, or "". */
export const readingLine = (open) => (reading ? `AMC reads your files.${waits?.open === open ? " Your message goes out after that." : ""}` : "");
function showReading({ state }) {
  const note = document.getElementById("c-reading");
  if (!note) return;
  note.textContent = readingLine(state.open);
  note.hidden = !reading;
}

/** Reads the chosen files once, one choice after the other. What stands beside the words is what goes out. */
export function takeFiles(api, files) {
  return readFirst(api, (here) => readFiles(api, files, here));
}
/** Something that stands beside the words later. A message waits for it. `work` gives why it does not go along, or "". */
export function readFirst(api, work) {
  const { open } = api.state, before = lastQuestion();
  // The first question of a new chat can get its number meanwhile, or another AI goes on in a copy. That is still the same chat.
  const here = () => api.state.open === open || (lastQuestion() !== before && lastQuestion().open === open && lastQuestion().taskId === api.state.open);
  const run = Promise.resolve(reading).catch(() => "").then(async (why) => await work(here) || why)
    .finally(() => { if (reading === run) { reading = null; showReading(api); } });
  reading = run;
  setTimeout(showReading, SOON, api);
  return run;
}

/** What the words are and where they go. */
const aim = ({ state: { open, ai, web, folder, way, setup, settings, tune } }) => JSON.stringify([field()?.value, open, ai?.provider, ai?.model, ai?.helperId, web, folder, way, setup?.name, settings, tune]);

/**
 * Each press that sends words asks this first. Reading large pictures takes a while, and the person decided about these words, these files,
 * this chat and this AI. When one of them is another one afterwards, nothing goes out. A second press for the same message waits
 * for the first one.
 */
export async function mayGo(api) {
  if (blankLeft(api)) return false;
  if (!reading) return true;
  const aimed = aim(api), mine = { open: api.state.open, aimed };
  if (waits?.aimed === aimed) return false;
  waits = mine;
  showReading(api);
  let why = "";
  while (reading) why = await reading.catch(() => "AMC could not read your files.") || why;
  if (waits === mine) waits = null;
  if (api.state.signedOut) return false;
  if (!why && aim(api) === aimed) return true;
  api.toast(why ? `${why} AMC did not send your message.`
    : "AMC did not send your message. The words, the chat, the AI or what it may use changed while it read your files. Check them and send it again.", { stay: true });
  return false;
}

/** Gives why a file does not go along, or "". `here`: whether the chat that the files are for is still open. */
async function readFiles(api, files, here) {
  const refuse = (why) => { api.toast(why, { stay: true }); return why; };
  if (api.state.signedOut) return "";
  if (!here()) return refuse(`“${files[0].name}” does not go along, because you opened another chat.`);
  if (api.state.settings?.detached) return refuse("Background work takes text only.");
  if (api.state.ai?.helperId) return refuse(scope(api.state.programs));
  const { can, ai } = api.state, input = pictures(api.state).length > 0 || readsPdf(can, ai) || audio(api.state) ? offerOf(can, ai).input : null;
  const pdfs = !pdfAsWords(can, ai) ? new Map() : await readPdfs(files.filter(isPdf), { most: can.limits.maxPromptBytes, largest: offerOf(can, ai).input.maxImagesBytes, sees: pictures(api.state).length > 0 });
  if (api.state.signedOut) return "";
  const scans = new Map([...pdfs.values()].flatMap(({ pictures: pages = [], said }) => pages.map((page) => [page, said])));
  files = files.flatMap((file) => pdfs.get(file)?.pictures ?? file); // the pages of a scan stand in its place
  const fitted = await fitPictures(files, input, { words: field()?.value ?? "", there: api.state.files });
  const one = (file) => (file.type.startsWith("image/") || file.type.startsWith("audio/") || /\.wav$/i.test(file.name) || isPdf(file)
    ? readMedia(file, input, fitted.get(file)) : isOffice(file.name) ? readOfficeFile(file, can.limits.maxPromptBytes) : readNativeTextAttachment(file, can.limits.maxPromptBytes));
  const read = await Promise.all(files.map(async (file) => pdfs.get(file) ?? (await Promise.allSettled([one(file)]))[0]));
  if (api.state.signedOut) return "";
  if (!here()) return refuse(`“${files[0].name}” does not go along, because you opened another chat.`);
  if (api.state.ai?.helperId) return refuse(scope(api.state.programs));
  const good = read.flatMap(({ value }, index) => value ? { ...value, ...(scans.has(files[index]) && { said: scans.get(files[index]) }) } : []), bad = files.filter((__, index) => read[index].status === "rejected");
  if (good.length > 0) api.draw({ files: [...api.state.files, ...good] });
  field()?.focus();
  if (good.some(({ said }) => said)) api.say(aboutScans(good).join(" "));
  if (bad.length > 0) {
    const [{ name, type, size }] = bad, picture = type.startsWith("image/"), pdf = isPdf(bad[0]), { plain } = read[files.indexOf(bad[0])].reason;
    const missing = pdf ? !readsPdf(can, ai) && !pdfAsWords(can, ai) : picture && pictures(api.state).length === 0;
    if (missing) return refuse(`${!ai ? "Choose an AI first." : pdf ? noPdf(can, ai) : `${nameOf(ai)} cannot see pictures.`} “${name}” does not go along.`);
    if (plain) return refuse(`“${name}” does not go along. ${plain}`);
    const most = pdf ? input?.maxImagesBytes : picture ? input?.maxFileBytes : /^audio/.test(type) ? input?.maxAudioFileBytes : can.limits.maxPromptBytes;
    return refuse(size > most ? `${pdf ? "This PDF" : picture ? "This picture" : `“${name}”`} has ${inKB(size)}. Up to ${inKB(most)} fit.`
      : pdf ? `“${name}” is not a PDF.` : `AMC could not take “${name}”. ${picture ? "Take a picture as PNG, JPEG, GIF or WebP." : "Take a file with plain text."}`);
  }
  return "";
}

/** Another AI answers now, wherever somebody chose it, and it takes no PDF: AMC takes the words out of the ones that wait, so the person sees
 *  before sending what goes along. Runs after every drawing of the chat. */
export function pdfsFor(api) {
  const { can, ai, files } = api.state, wait = files.filter(({ mimeType }) => mimeType === PDF);
  if (wait.length === 0 || !pdfAsWords(can, ai)) return;
  api.draw({ files: files.filter((one) => !wait.includes(one)) });
  void takeFiles(api, wait.map(({ name, data }) => new File([Uint8Array.from(atob(data), (sign) => sign.charCodeAt(0))], name, { type: PDF })));
}

function drop(index, _, api) {
  api.draw({ files: api.state.files.filter((__, at) => at !== Number(index)) });
}

function skill(name, _, api) {
  api.shut();
  const text = `/${name} ${field().value.replace(/^\/\S*\s*/, "")}`;
  write(text);
  keepDraft(api.state.open, text);
  field().focus();
  field().setSelectionRange(text.length, text.length);
}

export const acts = {
  ...usualActs, ...webActs, ...offerActs,
  "bar-more": rest, who, models, named, may, "folder-settings": may, "new-access": newAccess, use, add, pick, drop, skill,
  take: (index, _, api) => picked(api, offered[index]),
  "take-setup": async (name, _, api) => takeSetup(api, name),
  "take-all": (index, _, api) => moveOn(api, offered[index]),
  "take-new": takeNew
};
