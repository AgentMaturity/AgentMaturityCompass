// The page says what the server says. It decides nothing itself, and words from files and servers are shown as text.
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { owner } from "../self/facts.js";
import { close, lead, waiting } from "../self/parts.js";

const mayChange = s => owner(s.me) && !!s.me.nativeCsrfToken && !s.readOnly;

/** The button of a row. Only an owner sees a switch, and everybody sees the way to another page. */
function action(s, { action: does }, name) {
  if (!does) return "";
  if (does.page) return btn(does.label, { to: `./${does.page}` });
  if (!mayChange(s)) return "";
  const words = does.on ? "Switch on" : "Switch off";
  return html`<button type="button" class="btn" data-act="switch" data-val="${JSON.stringify(does)}" aria-label="${words}: ${name}">${words}</button>`;
}

const row = (s, one) => html`<li class="i-row"><div><h2>${one.title}</h2><p>${one.sentence}</p></div>${action(s, one, one.title)}</li>`;

function tool(s, one) {
  return [html`<strong>${one.label}</strong><br><code>${one.name}</code>`, one.kind,
    html`${one.now}${one.why && html`<br><small>${one.why}</small>`}${one.details.length > 0 && html`<details><summary>Details</summary>
      <ul>${one.details.map(text => html`<li dir="auto">${text}</li>`)}</ul></details>`}`,
    action(s, one, one.label)];
}

export function view(s) {
  const pending = waiting(s, "What an AI may do");
  if (pending) return pending;
  const { rules } = s;
  return html`${lead("What an AI may do", "These rules count for every AI in this folder.", owner(s.me) ? "" : "Only an owner can change them.")}
    ${s.message && html`<p role="status" class="y-said">${s.message}</p>`}
    ${!rules && html`<p role="alert">AMC could not read the rules now. Open the page again.</p>`}
    ${rules?.problem && html`<p role="alert">${rules.problem}</p>`}
    ${rules?.rows.length > 0 && html`<ul class="card i-rows">${rules.rows.map(one => row(s, one))}</ul>
    <div class="pro"><section class="block"><h2>All tools</h2><div class="card i-tools">${table(["Tool", "Kind", "What happens now", "Switch"], rules.tools.map(one => tool(s, one)))}</div></section>
      <p>These rules also count for Claude Code, Gemini CLI, pi and DeepSeek Harness, when AMC's hooks control them here.</p>
      <p>Private chats: ${rules.privateChats ? "allowed" : "not allowed"}. <a class="link" href="./settings#rules">Change this in Settings</a></p>
      <p>Fingerprint of the list: <code class="i-print">${rules.digest}</code></p>
      ${cmd("amc tools list", "The same list in a terminal.")}${cmd("amc tools sign", "Sign the list after you changed the file yourself.")}</div>`}`;
}

/** What the owner reads before signing. Every point that is less strict has its own tick. */
export const review = ({ words, weaker, also }, on) => html`<form class="y-invite" data-act="sign"><h2 tabindex="-1">${on ? "Switch this on?" : "Switch this off?"}</h2>
  ${words.map(text => html`<p dir="auto">${text}</p>`)}
  ${also.length > 0 && html`<h3>What else happens</h3><ul>${also.map(text => html`<li>${text}</li>`)}</ul>`}
  ${weaker.map((text, i) => html`<label class="y-warning"><bdi>${text}</bdi>
    <span><input required type="checkbox" id="weaker-${i}" name="weaker" value="${i}"> Yes, allow this</span></label>`)}
  <div class="actions"><button class="btn go" type="submit">Sign this change</button>${close("Cancel")}</div></form>`;
