// "Research a question": the AI writes a plan, the person changes it and starts, AMC asks one part after the other and then
// asks for a report whose numbers lead to the sources. All of it is one chat with ordinary questions (studyWords.js), so
// every rule, limit and record of a chat counts. The page asks the next part, and only while it stays open.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { words } from "../look/words.js";
import { ask, clean, refuse } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { connect } from "./connect.js";
import { now, openChat } from "./flow.js";
import { acts as menuActs, take } from "./menus.js";
import { nameOfChat } from "./list.js";
import { isPrivate, privateActs } from "./private.js";
import { saveText } from "./save.js";
import { webAccess } from "./setup.js";
import { pageOf } from "./sources.js";
import { GO_ON, MOST_PARTS, checkSources, cleanParts, isReport, partAsk, planAsk, plannedIn, reportAsk, reportFile, shownAs, sourcesIn, studyIn } from "./studyWords.js";
import { over } from "./turns.js";
import { waitsIn } from "./waiting.js";

/** Where a chat looks: on the web, in the folder, or nowhere. */
const placeOf = ({ web, folder }) => (web ? "web" : folder ? "folder" : "");
const studyOf = ({ turns, task }) => studyIn(turns, !task || task.turnEndReason === "complete");
const quiet = (view) => view.busy || view.readOnly || view.stale || view.pending || view.two || !view.task || over(view.task) || view.task.helperId;

/* ---- the question ---- */

/** The places where this AI can look, each with why not. */
function places(view) {
  const { can, ai } = view, secret = isPrivate(view), web = webAccess(can, ai), files = !secret && can.scope?.ready && !can.demo && can.providers?.find(({ id }) => id === ai?.provider)?.tools !== false;
  return [["web", "On the web", web.available, web.text],
    ["folder", "In my files", Boolean(files), files ? "It reads the files in the folder of this workspace." : secret ? "A private chat cannot work in a folder, because AMC keeps the record of that work." : "This AI cannot use a folder here."]];
}

let from = ""; // the words of the field that the box began with
function open(_, __, api) {
  const view = now(api.state), typed = field()?.value.trim() ?? "", all = places(view), here = placeOf(view);
  if (!view.ai) return connect(api, { then: async (page, ai) => { await take(page, ai); open(_, __, page); } });
  if (view.busy) { api.shut(); return refuse(api, "Wait until this answer is complete."); }
  from = typed === "/" ? "" : typed;
  const first = all.find(([id, , yes]) => yes && id === here) ?? all.find(([, , yes]) => yes);
  if (!first) return api.ask("Research a question", all.map(([, name, , why]) => html`<p><strong>${name}:</strong> ${why}</p>`), btn("Close", { act: "amc-shut" }));
  return api.show(html`<h2 tabindex="-1">Research a question</h2>
    <p>The AI writes a plan, and you can change it. Then it looks up one part after the other and writes a report with its sources.</p>
    <form class="c-name c-study-ask" data-act="study-plan"><label for="c-study-q">What do you want to find out?</label>
    <textarea id="c-study-q" rows="3" required maxlength="2000" autofocus>${from}</textarea>
    <fieldset><legend>Where should it look?</legend>${all.map(([id, name, yes, why]) => html`<label><input type="radio" name="where" value="${id}"${
      id === first[0] && html` checked`}${!yes && html` disabled`}><span><strong>${name}</strong><small>${why}</small></span></label>`)}</fieldset>
    <div class="actions"><button type="submit" class="btn go"><span>Write the plan</span></button>${btn("Not now", { act: "amc-shut", quiet: true })}</div></form>`,
  { label: "Research a question", look: "ask" });
}

/** The plan is the first question. A chat that looks in this place already goes on; else a new one begins. */
async function plan(_, __, api) {
  const question = clean(document.getElementById("c-study-q")?.value ?? ""), where = document.querySelector('.c-study-ask [name="where"]:checked')?.value;
  if (!question || !where) return undefined;
  const text = planAsk(question);
  api.shut();
  if (from && field()?.value.trim() === from) { write(""); keepDraft(api.state.open, ""); api.set({ typed: "" }); }
  if (placeOf(now(api.state)) !== where) {
    const { ai } = api.state;
    // A private chat goes on in a private one.
    if (api.state.chat || api.state.sent) await (isPrivate(now(api.state)) ? privateActs["new-private"](null, null, api) : openChat(api, "new"));
    if (api.state.open !== "new" || api.state.chat || api.state.signedOut) return undefined; // the page waits for AMC and has said so
    api.set({ ai });
    await menuActs.use(where, null, api);
    if (placeOf(now(api.state)) !== where) return refuse(api, "AMC could not open this place for the AI. Press + to try again.");
  }
  const went = await ask(api, text);
  if (went === false && !api.state.signedOut && !field()?.value) { write(question); keepDraft(api.state.open, question); api.set({ typed: question }); }
  return went;
}

/* ---- the plan, which the person changes ---- */

/** The lines as they stand in the page. Without the page: the ones of the AI. */
const rowsNow = () => [...document.querySelectorAll(".c-study-lines input")].map(({ value }) => value);
const rowsOf = (view, study) => (view.study?.open === view.open && view.study.of === study.question ? view.study.rows : study.offer.length ? study.offer : cleanParts([study.question])); // no list: one part
function draw(api, rows) {
  for (const box of document.querySelectorAll(".c-study-lines input")) box.defaultValue = box.value; // else the frame puts the old words back
  api.draw({ study: { open: api.state.open, of: studyOf(now(api.state)).question, rows } });
}

/** The plan takes the place of the answer that holds it, also when the person asked something else in between. */
export function studyPlan(view, turn) {
  if (!plannedIn(turn.you) && turn.you !== GO_ON) return "";
  const study = view.task && studyOf(view);
  if (!study?.offer || study.offered !== turn || quiet(view)) return "";
  const rows = rowsOf(view, study), where = placeOf(view), { length } = rows;
  return html`<form class="pane c-study-plan" data-act="study-start">${!study.offer.length && html`<div class="words">${words(turn.say)}</div>`}<header><h2>Is this the right plan?</h2><button type="submit" class="btn go"${!where && html` disabled`}><span>Start the research</span></button></header>
    <p>Change the lines as you like. AMC asks them one after the other, and then for the report.</p>
    <ol class="c-study-lines">${rows.map((row, at) => html`<li><label class="sr" for="c-part-${at}">Part ${at + 1}</label><input id="c-part-${at}" value="${row}" maxlength="400" autocomplete="off">${
      length > 1 && html`<button type="button" class="c-act" data-act="study-out" data-val="${at}" aria-label="Take out part ${at + 1}">Take out</button>`}</li>`)}</ol>
    ${length < MOST_PARTS && html`<button type="button" class="c-act" data-act="study-more">Add a part</button>`}
    <p class="tiny">${length + 1} answers with the report.${where === "web" && ` ${webAccess(view.can, view.ai).text}`}</p>
    ${!where && html`<p>The web is off in this chat. Switch it on below, then start.</p>`}</form>`;
}

/* ---- one part after the other ---- */

let going = ""; // the question of a search that this page sent. When its answer is complete, the next one goes out

async function send(api, study, words, byItself) {
  going = clean(words);
  addEventListener("amc-session-ended", () => { going = ""; }, { once: true });
  api.say(study.next < study.parts.length ? `Part ${study.next + 1} of ${study.parts.length}.` : "AMC asks for the report.");
  if (await ask(api, words, [], undefined, false, byItself) === false) { going = ""; api.draw({}); }
}

/** The addresses that the answers name, or the files that the AI opened, each once, with the words that stood there. */
function sourcesOf(study) {
  const found = new Map(), take = (key, one) => { if (!found.has(key)) found.set(key, one); };
  for (const { web, blocks, steps } of study.read) {
    for (const page of (web?.pages ?? []).filter(({ cited }) => cited).map(pageOf).filter(Boolean)) {
      const { block, start, end } = page.citations?.[0] ?? {};
      take(page.url, { url: page.url, note: [...blocks?.[block] ?? ""].slice(start, end).join("") });
    }
    for (const { text, status } of steps) {
      const file = status === "completed" && /^fs\.read (.+)$/.exec(text)?.[1];
      if (file && !/[\n\r]/.test(file)) take(file, { file });
    }
  }
  return [...found.values()];
}

/** `byItself`: the answer before it is complete, and nobody pressed now. */
function next(api, study, report = study.next >= study.parts.length, byItself = false) {
  const view = now(api.state), where = placeOf(view);
  if (report) return send(api, { ...study, next: study.parts.length }, reportAsk(sourcesOf(study), view.can.limits.maxPromptBytes), byItself);
  if (!where) return refuse(api, "The web is off in this chat. Switch it on below, then go on.");
  return send(api, study, partAsk(study.parts, study.next, where), byItself);
}

/** Called after an answer that this page followed. A message that waits goes first, and after a stop, a pause or a fault the person decides. */
export function goOnStudy(api) {
  const { fresh, fail, changing, steering, signedOut, halted, open: id } = api.state;
  if (!going || !fresh || signedOut || fail || changing || steering || waitsIn(id)) return;
  const view = now(api.state), last = view.turns.at(-1), study = view.task && studyOf(view);
  if (view.task?.handed && !view.task.handed.answered) return; // a plan or a question of the AI waits for the person
  if (quiet(view) || last?.you !== going || view.task.turnEndReason !== "complete" || view.task.stop || halted === view.task.lastClientRequestId) return;
  going = "";
  if (study?.parts && !study.report) void next(api, study, undefined, true);
}

/** The line above the field: which part it is, and what goes on by itself. */
export function studyLine(view) {
  const study = view.task && studyOf(view);
  if (!study?.parts || study.report && !view.busy || view.readOnly || over(view.task)) return "";
  if ((view.task.stop?.holds || view.changing) && !view.busy) return ""; // first the way past the limit, under the answer (stopAt.js)
  const { parts, next: at } = study, title = at < parts.length ? `Part ${at + 1} of ${parts.length}` : "The report";
  if (view.busy) {
    return view.turns.at(-1).you === going && html`<div class="c-study"><p><strong>Research: ${title}</strong> <span>${
      at < parts.length ? parts[at] : "The last answer"}</span></p><p class="tiny">${at < parts.length ? "AMC asks the next part by itself. Keep this chat open." : "The numbers in it lead to the sources."}</p></div>`;
  }
  const count = study.answers.filter(Boolean).length;
  return html`<div class="c-study"><p><strong>Research: ${count} of ${parts.length} parts are done</strong></p>
    <div class="actions">${btn(at < parts.length ? "Go on with the research" : "Write the report", { act: "study-go" })}${
      count > 0 && at < parts.length && btn("Write the report now", { act: "study-report", quiet: true })}</div></div>`;
}

/* ---- the report ---- */

const label = ({ url, file }) => file ?? url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
const leads = ({ n, url, file }) => (url ? html`<a href="${url}" target="_blank" rel="noreferrer noopener" aria-label="Source ${n}, ${new URL(url).host}">${n}</a>`
  : html`<span title="${file}">${n}<span class="sr">, ${file}</span></span>`);

const TIGHT = /(?<=[\p{L}\p{N})”%])[ \t]+(?=\[\d{1,3}[\],;])/gu; // the space before a number
const drawn = new Map(); // the page is drawn often, and a report does not change
/** The report with its numbers as links, and the list. A number that is not on the list stays as it is. */
export function reportText({ you, say }) {
  const key = `${you}\n${say}`;
  if (drawn.size > 20) drawn.clear();
  if (!drawn.has(key)) drawn.set(key, drawReport(you, say));
  return drawn.get(key);
}
function drawReport(you, say) {
  const list = new Map(sourcesIn(you).map((one) => [one.n, one.url ? pageOf(one) : one]).filter(([, one]) => one));
  const cites = (numbers) => html`${numbers.map((n) => (list.has(n) ? html`<sup class="c-src">${leads(list.get(n))}</sup>` : `[${n}]`))}`;
  const { all, without } = checkSources(say, new Set(list.keys())), bare = without.length;
  return html`${words(say.replace(TIGHT, ""), { cites })}<section class="c-sources" aria-label="Sources of this report"><p><strong>${list.size ? "Sources" : "This report has no source"}</strong></p>
    ${list.size > 0 && html`<ol>${[...list.values()].map((one) => html`<li value="${one.n}">${one.url
    ? html`<a href="${one.url}" target="_blank" rel="noreferrer noopener"><bdi>${label(one)}</bdi></a>` : html`<bdi>${label(one)}</bdi>`}</li>`)}</ol>
    ${all > 0 && html`<p>${bare ? `${all - bare} of ${all} sentences name` : "Every sentence names"} a source. AMC checked only that the number is on this list. Read the source before you rely on it.</p>`}
    ${bare > 0 && html`<details><summary>Show ${bare === 1 ? "the sentence" : `the ${bare} sentences`} without a source</summary><ul>${without.map((one) => html`<li>${one}</li>`)}</ul></details>`}`}
    ${btn("Save the report", { act: "study-save", icon: "save" })}</section>`;
}

/** A question of a search as a person reads it. What AMC wrote for the AI stands one press away. */
export function studyQuestion(you, id) {
  const shown = shownAs(you);
  return shown && html`<p><span class="sr">You wrote: </span>${shown.text}</p><details class="c-long c-for-ai" id="${id}"><summary><b class="c-open-it">What the AI was asked</b><b class="c-fold-it">Show less</b></summary><p>${shown.rest}</p></details>`;
}
export { isReport, reportFile };

export const studyActs = {
  study: open, "study-plan": plan,
  "study-out": (at, _, api) => draw(api, rowsNow().filter((__, index) => index !== Number(at))),
  "study-more"(_, __, api) {
    draw(api, [...rowsNow(), ""]);
    [...document.querySelectorAll(".c-study-lines input")].at(-1)?.focus();
  },
  "study-start"(_, __, api) {
    const view = now(api.state), study = studyOf(view), parts = cleanParts(rowsNow());
    if (!study?.offer || quiet(view)) return undefined;
    if (!parts.length) return refuse(api, "Write at least one part first.");
    return next(api, { ...study, parts, answers: [], read: [], next: 0 });
  },
  "study-save"(_, button, api) {
    const { task, turns } = now(api.state), turn = turns[[...document.querySelectorAll(".c-turn")].indexOf(button.closest(".c-turn"))];
    if (turn) saveText(nameOfChat(task, api.state.names), reportFile(turn));
  },
  "study-go"(_, __, api) {
    const view = now(api.state), study = view.task && studyOf(view);
    return study?.parts && !quiet(view) ? next(api, study) : undefined;
  },
  "study-report"(_, __, api) {
    const view = now(api.state), study = view.task && studyOf(view);
    return study?.parts && !quiet(view) ? next(api, study, true) : undefined;
  }
};
