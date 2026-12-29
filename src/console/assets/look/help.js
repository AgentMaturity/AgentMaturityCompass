// Help, for everybody and on every page: how AMC works, its words, what is new, and the way to somebody who helps.
import { apiGet } from "../api.js";
import { SURFACES } from "../chat/surfaces/words.js";
import { clinicOwner } from "../example/facts.js";
import { show } from "./boxes.js";
import { html } from "./html.js";
import { btn, line } from "./kit.js";
import { openNews } from "./news.js";
import { guideFor } from "./pageGuide.js";

/** Who has an account here. The page Settings has a part for this computer only then. */
const account = (me) => Boolean(me) && !me.thisComputer && me.userId !== "local-demo";

function openHelp(me) {
  show(html`${line("book", "Guide to this page", { to: guideFor(document.body.dataset.page), text: "Opens the website of AMC" })}
    ${line("book", "How AMC works", { act: "help-how", text: "In four steps" })}
    ${line("list", "Keyboard shortcuts", { act: "amc-keys", text: "And how to choose your own" })}
    ${line("list", "Words in AMC", { act: "help-words", text: "Its tools, and what lease and the others mean" })}
    ${line("file", "What is new", { act: "help-news", text: "What each version brought" })}
    ${clinicOwner(me) && line("agents", "Try an example", { to: "./example", text: "A clinic with made-up data. No AI runs" })}
    ${account(me) && line("computer", "Something is wrong", { to: "./settings#computer", text: "Check this AMC, repair it, make a report" })}
    ${line("open", "Ask or report a fault", { to: "https://github.com/AgentMaturity/AgentMaturityCompass/issues", text: "Opens a public page on GitHub" })}`,
  { label: "Help", look: "menu" });
}

const words = (list) => list.map(([name, text]) => html`<li><strong>${name}.</strong> ${text}</li>`);

async function openHow() {
  const { HOW } = await import("../welcomeGuide.js");
  show(html`<h2 tabindex="-1">How AMC works</h2><ol>${words(HOW)}</ol>
    <div class="actions">${btn("Close", { act: "amc-shut", go: true })}${btn("Words in AMC", { act: "help-words", quiet: true })}${
      btn("What leaves this computer", { to: "./leaves", quiet: true })}</div>`, { label: "How AMC works", look: "news" });
}

/** Each tool has the question that it answers. A word of the other list that is a tool too stands behind it. */
async function openWords() {
  const { GLOSSARY } = await import("../welcomeGuide.js"), tools = SURFACES.map(({ name, asks }) => [name, `${asks} ${GLOSSARY.find(([word]) => word === name)?.[1] ?? ""}`]);
  show(html`<h2 tabindex="-1">Words in AMC</h2><h3>The tools of AMC, and what each one answers</h3><ul>${words(tools)}</ul>
    <h3>Other words</h3><ul>${words(GLOSSARY.filter(([word]) => !SURFACES.some(({ name }) => name === word)))}</ul>
    <div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`, { label: "Words in AMC", look: "news" });
}

/** The same words as on the page where one signs in (loginView.js). */
async function openForgot() {
  const { loginForgot } = await import("../loginView.js");
  show(html`<h2 tabindex="-1">Forgot your password?</h2>${loginForgot(location.pathname.startsWith("/w/"))}
    <div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`, { label: "Forgot your password?", look: "news" });
}

export const helpActs = {
  "amc-help": (_, __, api) => openHelp(api.me),
  "help-how": openHow,
  "help-forgot": openForgot,
  "help-words": openWords,
  // Without an answer the box still says what is new. It only does not know which version runs here.
  "help-news": async () => openNews(await apiGet("/api/v1/health").then(({ version }) => version, () => undefined))
};
