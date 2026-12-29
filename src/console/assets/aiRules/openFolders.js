// Folders outside this one that an agent may read (src/rules/openFolders.ts).
import { html } from "../look/html.js";

/** @param {any} s @param {any} one the row @param {boolean} may an owner reads the page, and the list can change now */
export function openFolders(s, one, may) {
  const open = s.rules.folders?.open ?? [], agents = s.agents?.length > 0 ? s.agents : [{ id: "default" }];
  if (one.id !== "read" || !s.rules.folders || (!may && open.length === 0)) return "";
  return html`<details class="i-which" id="which-folders"${s.which === "folders" && html` open`}><summary>More folders</summary>
    <p>A folder counts for new chats, or after “Go on under the new rules”. Commands do not reach it.</p>
    ${open.length === 0 ? html`<p>Agents read only this folder.</p>` : html`<ul class="i-list">${open.map(({ path, agent, problem }) => html`<li><span><code dir="auto">${path}</code><small>${(agents.length > 1 || agent !== agents[0].id) && `For the agent ${agent}. `}${problem ? `Closed now: ${problem}` : "Only for reading."}</small></span>${
      may && html`<button type="button" class="btn quiet" data-act="switch" data-val="${JSON.stringify({ folder: { path, agent, on: false } })}" aria-label="Close: ${path}, for the agent ${agent}">Close</button>`}</li>`)}</ul>`}
    ${may && html`<form data-act="addFolder" class="i-add"><label class="i-wide" for="folder-path">Folder<input id="folder-path" name="path" required maxlength="1024" autocomplete="off" autocapitalize="none" spellcheck="false" dir="auto" placeholder="~/projects/api" aria-describedby="folder-hint"></label>
      ${agents.length > 1 ? html`<label for="folder-agent">Agent<select id="folder-agent" name="agent">${agents.map(({ id }) => html`<option value="${id}">${id}</option>`)}</select></label>` : html`<input type="hidden" name="agent" value="${agents[0].id}">`}
      <button class="btn" type="submit">Open for reading</button><p id="folder-hint">The agent can read, list and search there, and change nothing. Files that usually hold keys stay closed.</p></form>`}</details>`;
}
