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

const number = (id, label, value, min, max) => html`<label for="limit-${id}">${label}<input id="limit-${id}" name="${id}" type="number" required min="${min}" max="${max}" value="${value}"></label>`;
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
