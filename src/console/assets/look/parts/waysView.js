// How the sheet "Which AI should answer?" looks. First a list of ways. Then, for one way, a box of dark glass: at its top the
// thing that goes in (a key, the page of a company, an AI on this computer), on its front the words and the next step.
// `sheet` is what ways.js knows about the open sheet. A key is never part of it.
import { day } from "../dates.js";
import { roomAdvice } from "../../chat/aiFacts.js";
import { ruled, unavailable } from "./aiRules.js";
import { COMPANIES, PLAN, PROGRAMS, SMALL, companyOf, goesTo, nameOf, offerOf, stays } from "../../chat/ais.js";
import { html } from "../html.js";
import { ico } from "../icons.js";
import { address, btn, cmd, line, seg } from "../kit.js";

const LIMITS = [5, 10, 25, 50], DAYS = [[7, "A week"], [30, "30 days"], [90, "90 days"]];
/** The page on which a person says yes, and the company that shows it. */
const PAGES = {
  [PLAN]: ["OpenAI", "auth.openai.com", "What you share with AMC"],
  openrouter: ["OpenRouter", "openrouter.ai/auth", "A key for this computer"]
};

/* ---- the list ---- */

const way = (icon, name, text, val, act = "way-open") => line(icon, name, { act, val, text, cls: "u-way" });

/** Under a signed list a way stands here only when it can end in an answer. */
const leads = (can, ids) => !ruled(can) || can.providers.some(({ id, refused }) => !refused && Object.hasOwn(ids, id));

function connecting({ can, plan, found }) {
  const small = offerOf(can, { provider: SMALL }), signedIn = plan === "connected";
  return html`${plan && !ruled(can) && way("person", "Continue with ChatGPT", signedIn ? "You are signed in. It uses your ChatGPT plan."
    : "Uses your ChatGPT plan. OpenAI shows you what you share.", PLAN)}
    ${leads(can, COMPANIES) && way("key", "Paste a key", "Claude, OpenAI, Gemini, Grok, DeepSeek, Mistral and others. You pay that company for what you use.", "key")}
    ${leads(can, PROGRAMS) && here(small, found)}
    ${leads(can, { openrouter: 1 }) && way("globe", "Connect OpenRouter", "One account, many AIs. You pay for what you use, up to a limit that you set.", "openrouter")}
    ${!ruled(can) && plans(plan)}`;
}

const here = (small, found = []) => way("computer", found.length ? "Another AI on this computer" : "Use an AI on this computer",
  `Ollama, LM Studio${small ? ", or the small AI of this Mac" : " and others"}. Free.`, "local");

/** The AI of a program that stands first there. */
export const usualOf = ({ models, suggested }) => models.find(({ id }) => id === suggested) ?? models[0];
/** What already runs here, by its name. It answers after one press. */
const running = (found) => found.map((program) => {
  const usual = usualOf(program), ai = { provider: program.id, ...usual };
  const where = ai.leaves ? goesTo(ai) : `${program.id === SMALL ? "It is part of AMC" : `${program.name} runs it`} on this computer. ${stays(ai) ? "Free, and your words stay here." : "It needs no key."}`;
  return way("computer", usual.name, [where, roomAdvice(ai)].filter(Boolean).join(" "), program.id, "way-found");
});

/** Read on the companies' own pages. AMC never signs in with a Claude or a Google plan. */
const plans = (chatgpt) => html`<p class="u-tell">Which plans work? ${chatgpt && html`<strong>ChatGPT:</strong> yes, for a chat of words on this computer.`}
  <strong>Claude:</strong> only in Anthropic's own program, Claude Code, and AMC can watch it there. <strong>Google:</strong> not in AMC.
  <strong>Everybody else:</strong> with a key.</p>`;

/** Only an owner may save a key. Everybody else can use what an owner has connected, and what runs on this computer. */
function asking({ can, found }) {
  const saved = can.providers.filter(({ id, credential, refused }) => !refused && credential?.configured && Object.hasOwn(COMPANIES, id));
  return html`${saved.map(({ id: provider }) => way("cloud", `Use ${nameOf({ provider })}`,
    `An owner has connected ${companyOf({ provider })}. Each answer can cost money.`, provider, "way-ready"))}${leads(can, PROGRAMS) && here(false, found)}
    <p class="u-tell">${saved.length ? "An owner of this workspace can connect more AIs."
    : "An owner of this workspace can connect Claude, GPT and others. Ask one of them."}</p>`;
}

const list = (sheet) => html`${
  sheet.waiting && html`<p class="u-kept"><q>${sheet.waiting}</q><small>Your words are kept.</small></p>`}${
  sheet.helpers && html`<h3 class="c-group">AIs that AMC asks</h3>`}${unavailable(sheet.can)}${running(sheet.found ?? [])}${sheet.mine ? connecting(sheet) : asking(sheet)}${sheet.helpers}${
  sheet.can.providers.some(p => p.id === "stub" && !p.refused) && html`<hr>${
    way("eye", "Look first, with made-up answers", "No AI runs. AMC makes up the answers.", "stub", "way-ready")}`}`;

/* ---- the box ---- */

const box = (thing, front, cls = "") => html`<div class="u-vault ${cls}"><i class="u-wall" aria-hidden="true"></i>
  <div class="u-well">${thing}</div><div class="u-lock pane">${front}</div></div>`;
const back = (to, words) => html`<button type="button" class="u-back" data-act="way-open" data-val="${to}">${
  ico("back", 18)}<span>${words}</span></button>`;
const ALL = back("", "All ways");
/** The same three questions for every way. */
const facts = (...answers) => html`<dl class="u-row">${["Your words", "Cost", "For agents too"].map((name, at) =>
  html`<div><dt>${name}</dt><dd>${answers[at]}</dd></div>`)}</dl>`;
const front = (title, text, more, does) => html`<h2>${title}</h2>${text && html`<p>${text}</p>`}${more}<div class="u-do">${does}</div>`;

/* ---- a key ---- */

const KEY = "M27 1.5H313a25 25 0 0 1 25 25V127a25 25 0 0 1-25 25H240l-16 16v22l-21 13v14l21 13v15l-33 21v12l21 13v14l-14 10v13"
  + "L188 351H147L116 324V168L100 152H27A25 25 0 0 1 2 127V26.5A25 25 0 0 1 27 1.5ZM296 24a16 16 0 1 0 .01 0Z";
const keyThing = (name) => html`<div class="u-key" aria-hidden="true"><svg viewBox="0 0 340 353"><defs>
  <linearGradient id="u-e" x2=".4" y2="1"><stop class="u-e1"/><stop class="u-e2" offset="1"/></linearGradient>
  <linearGradient id="u-g" x1="1" x2=".25" y2="1"><stop class="u-g1"/><stop class="u-g2" offset=".25"/>
  <stop class="u-g3" offset="1"/></linearGradient></defs><path class="u-body" fill="url(#u-e)" fill-rule="evenodd" d="${KEY}"/>
  <path class="u-cut" d="M137 172V318M151 172V334"/>
  <path class="u-full" fill="url(#u-g)" fill-rule="evenodd" d="${KEY}"/></svg>
  <div class="u-head"><strong>${name}</strong><span>It goes in here</span><i class="u-dots"></i></div></div>`;

const SHORTEST = 8; // signs. AMC takes no shorter key
const TESTED = "The test costs nothing. No AI gets a question.";
/** What the test of a key does. Two companies give AMC no way to test one. */
const testOf = ({ name, canList }) => (canList ? TESTED
  : `AMC has no test for a key from ${name}. Your first question shows if it works.`);

/** What stands in the field before a person types. */
export const NOTHING = { size: 0 };

/** The words under the field while a key is typed or pasted. company: whose key it is. sure: AMC knows it by its beginning. */
export function keyWords({ companies, bad, question, testing }, { size, company, sure }) {
  if (testing) return html`<p><strong>AMC tests the key at ${testing}.</strong><br>This takes a few seconds.</p>`;
  if (question) return html`<p><strong>${question}</strong><br>The old one stays until this one is accepted.</p>`;
  if (bad && size === 0) return html`<p class="u-bad">${ico("alert", 20)}<span>${bad}</span></p>`;
  if (size < SHORTEST) return html`<p>An access code from an AI company. It works like a password.
    <button type="button" class="u-in" data-act="way-open" data-val="where">Where do I get one?</button></p>`;
  if (sure) return html`<p><strong>This looks like a key from ${company.name}.</strong><br>${testOf(company)}</p>`;
  return html`<p id="u-whose"><strong>Which company is it from?</strong></p><div class="pills" role="group" aria-labelledby="u-whose">${
    companies.map(({ id, name }) => html`<button type="button" class="pill" data-act="way-whose" data-val="${id}" aria-pressed="${
      String(id === company?.id)}">${name}</button>`)}</div>${company && html`<p>${testOf(company)}</p>`}`;
}

export function keyDoes({ question, testing }, { size, company }) {
  if (question) return html`${btn("Replace it", { act: "way-in", val: "replace", go: true })}${
    btn("Use the old one", { act: "way-ready", val: company.id, quiet: true })}`;
  return html`${btn(company?.canList === false ? "Lock it in" : "Lock it in and test it",
    { act: "way-in", go: true, off: Boolean(testing) || size < SHORTEST || !company })}<p>You can take it out at any time.</p>`;
}

function closedStore({ locked }) {
  const [, command] = /: (amc [\w -]+)$/.exec(locked) ?? [];
  return html`${ALL}${box(keyThing("Your key"), front("AMC cannot open your keys.", locked, "", html`${
    btn("Look again", { act: "way-look", val: "key", go: true })}${
    command && btn("Copy the command", { act: "amc-copy", val: command, quiet: true })}`))}`;
}

function key(sheet) {
  if (sheet.locked) return closedStore(sheet);
  return html`${sheet.note ? html`<p class="u-note">${sheet.note}</p>` : ALL}${box(keyThing("Your key"), html`<form data-act="way-in"><label class="u-field"><span>Your key</span>
    <input type="password" id="u-key" maxlength="16384" autofocus placeholder="Paste it here" autocomplete="off" autocapitalize="off"
      spellcheck="false" aria-describedby="u-say"></label></form>
    <div class="u-say" id="u-say" role="status">${keyWords(sheet, NOTHING)}</div>
    <div class="u-do" id="u-do">${keyDoes(sheet, NOTHING)}</div>
    ${facts("Go to that company", "You pay for what you use", "Yes")}`)}`;
}

/** Saved, but AMC did not reach the company. */
const untested = ({ provider, said }) => html`${ALL}${box(keyThing(companyOf({ provider })), html`${
  front("Saved, not tested.", said, "", html`${btn("Test it again", { act: "way-test", val: provider, go: true })}${
    btn("Use an AI on this computer", { act: "way-open", val: "local", quiet: true })}`)}${
  facts(`Go to ${companyOf({ provider })}`, "You pay for what you use", "Yes")}`, "on")}`;

const pickOne = (models, chosen) => html`<select id="u-name" name="model"${!chosen && html` autofocus`}>${
  models.map(({ id, name }) => html`<option value="${id}"${id === chosen && html` selected`}>${name}</option>`)}</select>`;
const typeOne = html`<input id="u-name" name="model" autofocus required maxlength="200" autocomplete="off" autocapitalize="off"
  spellcheck="false" pattern="[a-zA-Z0-9][a-zA-Z0-9.\\/:_+@\\-]*">`;

/** Where AMC has no list, or no usual AI, the person says which one. */
function name({ provider, models, said }) {
  const company = companyOf({ provider }), known = models.length > 0;
  return html`${ALL}${box(keyThing(company), html`<form data-act="way-named">${front(`Which AI of ${company}?`, said,
    html`<label class="u-field"><span>${known ? "Its name" : `Its name, as ${company} writes it`}</span>${
      known ? pickOne(models) : typeOne}</label>`, btn("Use this one", { act: "way-named", go: true }))}</form>`, "on")}`;
}

const where = ({ companies }) => html`${back("key", "Back to the key")}<section class="u-where">
  <h2 tabindex="-1" autofocus>Never had a key?</h2>
  <p>A key is an access code from an AI company. AMC shows it to the company, and the company lets your questions in. Making one
  costs nothing. You then pay the company for the text you send and get back. A ChatGPT or Claude plan does not pay for it.</p>
  <p><strong>Anyone who has your key can use it, and you pay.</strong> Paste it only here.</p>
  <p>Sign in at a company and look for “API keys”:</p><ul>${companies.map((company) => html`<li><a href="${
    address(company.keyPage)}" target="_blank" rel="noopener noreferrer"><strong>${company.name}</strong><small>${
    new URL(company.keyPage).host}</small></a></li>`)}</ul></section>`;

/* ---- an AI on this computer ---- */

/** Where AMC looks for each program by itself. nativeRouteDefaults.ts holds the same addresses. */
export const USUAL = { ollama: "127.0.0.1:11434", lmstudio: "127.0.0.1:1234", vllm: "127.0.0.1:8000", llamacpp: "127.0.0.1:9931" };
/** Another address that an owner signed for a program, or nothing. */
const placeOf = ({ can }, id) => offerOf(can, { provider: id })?.address;

function tile(sheet, { id, name: called, models }) {
  const { pick } = sheet, how = !models ? "Not running" : id === SMALL ? "Ready now" : "Found";
  const inside = html`<strong>${called}</strong><span>${models && ico("check", 18)}${how}</span>`;
  return models ? html`<button type="button" class="u-tile" data-act="way-pick" data-val="${id}" aria-pressed="${
    String(id === pick)}">${inside}</button>` : html`<span class="u-tile none">${inside}</span>`;
}

const out = (to, name) => html`<a class="link" href="${to}" target="_blank" rel="noopener noreferrer">${name}</a>`;
const localGoes = (ai) => (stays(ai) ? "Stay on this computer"
  : ai.leaves ? `Go to the cloud of ${companyOf(ai)}` : `Go to ${companyOf(ai)} on this computer`);
const lookAgain = (go) => btn("Look again", { act: "way-open", val: "local", go, quiet: !go });
const typeIt = ({ may, pick }) => may && btn(pick ? "Another address" : "Type its address", { act: "way-open", val: "place", quiet: true });
/** Stands where a program is asked at another address than usual. */
const atPlace = (sheet, id) => placeOf(sheet, id) && html`<p>AMC asks it at ${placeOf(sheet, id)}. ${sheet.may === "sign" && html`<button type="button" class="u-in" data-act="way-usual"
  data-val="${id}">Use the usual address again</button>`}</p>`;
/** For somebody who never ran an AI here. The pages open only on a press, and AMC loads nothing. */
const GET = html`<p class="u-get">None here yet? Ollama is a free program that runs an AI on this computer. You get it at ${out("https://ollama.com/download", "ollama.com")}.
  LM Studio is a free app that does the same, with a window where you choose the AI. You get it at ${out("https://lmstudio.ai/download", "lmstudio.ai")}.</p>`;

/** One program with its AIs. Where it has more than one, the person can take another. */
function program(sheet, { id: provider, name: called, models }, ai, others) {
  return html`${front(`AMC looked and found ${called}.`, [`It needs no key. ${goesTo(ai)}`, roomAdvice(ai)].filter(Boolean).join(" "),
    html`${atPlace(sheet, provider)}${models.length > 1 && html`<label class="u-field"><span>Which AI?</span>${pickOne(models, ai.id)}</label>`}`,
    html`${btn(`Use ${called}`, { act: "way-local", go: true })}${lookAgain(false)}${typeIt(sheet)}${
      others.map(({ id, name: other }) => btn(other, { act: "way-pick", val: id, quiet: true }))}`)}${
    facts(localGoes(ai), ai.leaves ? `As ${called} says` : "Free", "Yes")}`;
}

function localFront(sheet) {
  const { programs, pick, model } = sheet, found = programs.find(({ id }) => id === pick);
  if (!found) {
    const moved = programs.find(({ id, models }) => !models && placeOf(sheet, id));
    return front("Nothing found.", moved ? `${moved.name} does not answer. Start it there, then look again.` : "Open the Ollama app, or start the server in LM Studio. Then look again.",
      html`${moved ? atPlace(sheet, moved.id) : GET}${cmd("ollama serve", "Starts Ollama")}`, html`${lookAgain(true)}${typeIt(sheet)}`);
  }
  if (found.models.length === 0) return front(`${found.name} runs, but it has no AI yet.`,
    `Load one in ${found.name}, then look again.`, "", lookAgain(true));
  if (pick === SMALL) return html`${front("The small AI is ready now.",
    "It is free and needs no key. It has room for a short chat, and it answers only you, at this Mac.", "",
    btn("Use the small AI", { act: "way-local", go: true }))}${facts("Stay on this computer", "Free", "No")}`;
  return program(sheet, found, { provider: pick, ...found.models.find(({ id }) => id === model) },
    programs.slice(3).filter(({ id, models }) => models && id !== pick));
}

const local = (sheet) => html`${ALL}${box(html`<div class="u-fan" role="group" aria-label="The AIs on this computer">${
  sheet.programs.slice(0, 3).map((one) => tile(sheet, one))}</div>`, localFront(sheet))}${unavailable(sheet.can)}`;

/** A program that answers at another address than AMC looks at by itself. */
function place({ can, may, which = "lmstudio", typed = "", said, far }) {
  const offered = Object.entries(PROGRAMS).filter(([id]) => can.providers.some((p) => p.id === id && !p.refused));
  const thing = html`<div class="u-fan" aria-hidden="true"><i></i><span class="u-tile none"><strong>Your program</strong><span>At its own address</span></span></div>`;
  if (may !== "sign") return html`${back("local", "Back")}${box(thing, front("Another address needs an account.",
    "It counts for everybody who works here, so AMC writes down who chose it.", cmd("amc models address lmstudio http://127.0.0.1:1235 --yes", "Or in a terminal"),
    btn("Make an account", { act: "amc-account", val: "Make an account", go: true })))}`;
  return html`${back("local", "Back")}${box(thing, html`<form data-act="way-place">${front(said ? "Nothing changed." : "Where does your AI answer?",
    said || "The program shows its address where you start its server.", html`
    <label class="u-field"><span>Which program?</span><select id="u-which" name="program">${
      offered.map(([id, name]) => html`<option value="${id}"${id === which && html` selected`}>${name}</option>`)}</select></label>
    <label class="u-field"><span>Its address</span><input id="u-at" name="address" value="${typed}" placeholder="http://127.0.0.1:1235" required autofocus
      maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <p>AMC then asks it there, for everybody who works here.</p>`, html`${btn("Use this address", { act: "way-place", go: true })}${
    far && btn("A server elsewhere", { to: "./integrations?view=ais#firm-server", quiet: true })}`)}</form>`)}`;
}

/* ---- a yes on the page of a company ---- */

const until = (days) => day(Date.now() + days * 86_400_000, { year: false });
const card = ({ limit, days }) => html`<div class="u-pay" aria-hidden="true"><b>OpenRouter</b><strong>$${limit}</strong>
  <span>at most<br>until ${until(days)}</span></div>`;
const page = ([, at, title]) => html`<div class="paper u-page" aria-hidden="true"><p>${ico("lock", 16)}<span>${at}</span></p>
  <strong>${title}</strong></div>`;

function wait({ way: id, link, opened }) {
  const [company] = PAGES[id];
  return html`${back(id, "Cancel")}${box(page(PAGES[id]), front("AMC waits for you.",
    `Finish on ${company}'s page. Nothing is connected before that.`, "",
    html`<a class="btn${opened ? " quiet" : " go"}" href="${address(link)}" target="_blank" rel="noopener noreferrer"><span>${
      opened ? "Open the page again" : `Open ${company}'s page`}</span></a>`))}`;
}

const STAY = html`<label class="u-keep"><input type="checkbox" id="u-stay" name="keep" checked><span>Keep me signed in on this computer</span></label>`;
const plan = ({ said, state }) => html`${ALL}${box(page(PAGES[PLAN]), html`${
  front(said ? "Nothing was connected." : "You sign in on OpenAI's page.",
    said || "OpenAI shows you what you share. AMC never sees your password or your old chats.", STAY,
    html`${btn("Continue with ChatGPT", { act: "way-go", go: true })}${
      state === "failed" && btn("Use another account", { act: "way-go", val: "different", quiet: true })}`)}${
  facts("Go to OpenAI", "Your plan pays", "No")}`)}`;

/** The two limits of the key that OpenRouter makes for AMC. */
const limits = ({ said, limit, days }) => html`${said && html`<h2>Nothing was connected.</h2><p>${said}</p>`}
  <div class="u-set"><span>It may spend at most</span>${
    seg("way-limit", limit, LIMITS.map((usd) => [usd, `$${usd}`]), "It may spend at most")}
    <span>It ends after</span>${seg("way-days", days, DAYS, "It ends after")}</div>
  <div class="u-do">${btn("Connect OpenRouter", { act: "way-go", go: true })}<p>You approve both on OpenRouter's page.</p></div>`;
const replaceIt = ({ question }) => front(question, "The old one stays until OpenRouter gives AMC a new one.", "",
  html`${btn("Replace it", { act: "way-go", val: "replace", go: true })}${
    btn("Use the old one", { act: "way-ready", val: "openrouter", quiet: true })}`);
const router = (sheet) => html`${ALL}${box(card(sheet), html`${sheet.question ? replaceIt(sheet) : limits(sheet)}${
  facts("Go to OpenRouter, then to the AI you pick", "You pay OpenRouter", "Yes")}`)}`;

const STEPS = { "": list, key, where, untested, name, local, place, wait, [PLAN]: plan, openrouter: router };
export const draw = (sheet) => html`<h2 class="u-title" tabindex="-1">${sheet.title}</h2>${STEPS[sheet.step](sheet)}
  <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`;
