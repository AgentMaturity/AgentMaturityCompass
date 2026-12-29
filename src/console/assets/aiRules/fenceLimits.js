// The home folder, the numbers for commands, and keys in written files (src/rules/fenceLimits.ts).
import { html } from "../look/html.js";

const change = (value, words, look = "btn") => html`<button type="button" class="${look}" data-act="switch" data-val="${JSON.stringify(value)}">${words}</button>`;

/** @param {any} s @param {any} one the row @param {boolean} may an owner reads the page, and the list can change now */
export function keysInFiles(s, one, may) {
  const { limits } = s.rules;
  if (one.id !== "change" || !limits || !one.on) return "";
  const refused = limits.keys === "refused";
  return html`<details class="i-which" id="which-keys"${s.which === "keys" && html` open`}><summary>Keys and passwords</summary>
    <p>${refused ? "AMC refuses to write what looks like a key into a file, and tells the AI what to do instead." : "An AI can write a key or a password into a file here."}</p>
    ${may && change({ keys: !refused }, refused ? "Let an AI write keys into files" : "Do not write keys into files")}
    <p>AMC looks at what an AI writes with its file tools. It does not look at what a command writes.</p></details>`;
}

const number = (id, label, value, min, max) => html`<label class="i-wide" for="limit-${id}">${label}<input id="limit-${id}" name="${id}" type="number" required min="${min}" max="${max}" value="${value}"></label>`;
/** What commands may read outside this folder, on a Mac, and for Pro how long they run. */
export function commandLimits(s, one, may) {
  const { limits, commands } = s.rules;
  if (one.id !== "commands" || commands?.state !== "on" || !limits?.numbers) return "";
  const { home, numbers } = limits, { usual, longest, programs } = numbers;
  return html`${home === "open" && html`<p class="i-home">Commands can read all your files on this Mac, except the places where programs keep keys.</p>${may && change({ limits: { home: "closed" } }, "Close my home folder for commands")}`}
    <details class="i-which${home !== "closed" ? " pro" : ""}" id="which-limits"${s.which === "limits" && html` open`}><summary>Limits of commands</summary>
      ${home === "closed" && html`<p>Commands read this folder and your tools, and nothing else of your home folder. They can still learn that a file with an exact name is there.</p>
        ${may && change({ limits: { home: "open" } }, "Let commands read the rest of my home folder")}`}
      <div class="pro"><h3>Numbers</h3>${may ? html`<form data-act="setNumbers" class="i-add">${number("usual", "Usual time in minutes", usual, 1, 10)}${number("longest", "Longest time in minutes", longest, 1, 10)}${number("programs", "Programs at once", programs, Math.min(16, programs), 4096)}
        <button class="btn" type="submit">Change</button><p>The usual time counts when the AI names none. What needs longer runs in the background, for up to 2 hours. Checks have their own time.</p></form>`
        : html`<p>A command runs for ${longest === 1 ? "1 minute" : `${longest} minutes`} at most and starts up to ${programs} programs at once.</p>`}</div></details>`;
}
/** Names of the environment that commands get, such as DATABASE_URL. AMC never shows a value. */
export function commandNames(s, one, may) {
  const { limits, commands } = s.rules, names = limits?.names;
  if (one.id !== "commands" || commands?.state !== "on" || !names) return "";
  const led = globalThis.location?.hash === "#names"; // a chat leads here, also without Pro
  return html`<details class="i-which${led ? "" : " pro"}" id="which-names"${(s.which === "names" || led) && html` open`}><summary>Values for commands</summary>
    <p>Some programs need a value from the environment, such as DATABASE_URL for a test. A command gets no such value unless an owner names it here. The rules hold only the name.</p>
    ${names.length > 0 && html`<ul class="i-list">${names.map(({ name, set }) => html`<li><span><code>${name}</code> ${set ? "has a value here" : "has no value here"}</span>${may && html`<button type="button" class="btn quiet" data-act="switch" data-val="${JSON.stringify({ limits: { name, on: false } })}" aria-label="Take away: ${name}">Take away</button>`}</li>`)}</ul>`}
    ${names.some(({ set }) => !set) && html`<p>AMC looks where it was started. Set the value there, then start AMC again.</p>`}
    ${may && html`<form data-act="addName" class="i-add"><label class="i-wide" for="env-name">Name<input id="env-name" name="name" required maxlength="128" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="DATABASE_URL" aria-describedby="env-hint"></label>
      <button class="btn" type="submit">Let commands have it</button><p id="env-hint">Write the name and not the value. Keys of AI companies stay closed.</p></form>`}</details>`;
}
/** What happens to commands after a chat read something from the web, from another program or from another folder. */
export function afterWeb(s, one, may) {
  const { limits, commands } = s.rules, care = limits?.afterWeb;
  if (one.id !== "commands" || commands?.state !== "on" || !care) return "";
  const { asks, closes } = care, set = (next, words) => change({ limits: { afterWeb: { ...care, ...next } } }, words);
  return html`<details class="i-which pro" id="which-afterWeb"${(s.which === "afterWeb" || globalThis.location?.hash === "#afterWeb") && html` open`}><summary>After the web</summary>
    <p>A web page, the answer of another program or a file from another folder can hold orders for the AI. AMC cannot tell whether a text is harmless. It only remembers that one came in, until the chat ends. A command that reached a web site counts too.</p>
    <p>${asks ? "AMC then asks again before commands that a rule lets run without a question. A yes that somebody gave for the whole chat ends too, also the one for small changes. A new yes counts until the next such text." : "What a rule or a yes for the chat lets run without a question goes on without one in such a chat."}</p>${may && set({ asks: !asks }, asks ? "Ask no more than usual" : "Ask again after the web")}
    <p>${closes ? "Commands reach no web site any more in such a chat, also after one of them reached a site." : "Commands can still reach the open web sites in such a chat."}</p>${may && set({ closes: !closes }, closes ? "Leave the open web sites open" : "Close the web sites then")}</details>`;
}
