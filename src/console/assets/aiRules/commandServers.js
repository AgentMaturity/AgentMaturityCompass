// Whether commands may start servers on this computer, for example for a test.
import { html } from "../look/html.js";

const change = (value, words, name = words, look = "btn") => html`<button type="button" class="${look}" data-act="switch" data-val="${JSON.stringify({ servers: value })}" aria-label="${name}">${words}</button>`;

/** @param {any} s @param {any} one the row @param {boolean} may an owner reads the page, and the list can change now */
export function commandServers(s, one, may) {
  const { commands, servers } = s.rules;
  if (one.id !== "commands" || commands?.state !== "on" || !servers || (servers.refusal && !servers.on)) return "";
  const { on, reach } = servers;
  return html`<details class="i-which" id="which-servers"${(s.which === "servers" || globalThis.location?.hash === "#servers") && html` open`}><summary>Test servers</summary>
    <p>${on ? "Commands may start servers on this computer and use them. Every other program here stays closed for them." : "Commands start no servers on this computer, so tests that need one fail."}</p>
    ${on && html`<p>Open such a server in your browser with localhost in the address, for example http://localhost:3000. Do not use 127.0.0.1 there, because AMC itself may use it.</p>`}
    ${may && change({ on: !on }, on ? "Let commands start no servers" : "Let commands start servers")}
    ${on && html`<div class="pro"><h3>Programs that run already</h3>
      ${reach.length > 0 && html`<ul class="i-list">${reach.map(port => html`<li><code>${port}</code>${may && change({ port, on: false }, "Close", `Close: ${port}`, "btn quiet")}</li>`)}</ul>`}
      ${may && html`<form data-act="addPort" class="i-add"><label class="i-wide" for="server-port">Port<input id="server-port" name="port" type="number" required min="1" max="65535" autocomplete="off" placeholder="5432" aria-describedby="port-hint"></label>
        <button class="btn" type="submit">Open</button><p id="port-hint">For example a database that a test needs. AMC looks at the ports before each command. A program that starts to listen later, while a command runs, can be reached by it.</p></form>`}</div>`}</details>`;
}
