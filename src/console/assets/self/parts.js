import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";

export const lead = (title, line, more) => html`<div class="lede"><h1>${title}</h1>
  ${line && html`<p>${line}</p>`}${more && html`<p class="soft">${more}</p>`}</div>`;

export function waiting(state, title) {
  if (state.loading) return html`<h1 class="sr">${title}</h1><p id="pageLoading" role="status">Loading…</p>`;
  // The frame owns the sign-in and connectivity notices. Keep a loaded page available when one request fails.
  if (state.signedOut || !state.me) return html`<h1 class="sr">${title}</h1>`;
  return null;
}

/** `named`: the name of a folder stands in the command. */
export const command = (text, note, named = false) => html`<div class="cmd y-line"><code${named && html` data-named`}>${text}</code><span class="tiny">${note}</span>
  <button type="button" class="icon-btn" data-act="amc-copy" data-val="${text}" aria-label="Copy ${text}">${ico("copy")}</button></div>`;
export const close = (label = "Close") => btn(label, { act: "amc-shut", quiet: true });

/** The same review from Chat, Settings and the list of rules. Only the agent page asks for a signature. */
export const earlierFolder = "This folder keeps the rules of an earlier AMC.";
export const reviewWorking = (owner, agent = "default") => owner
  ? btn("Review working rules", { to: "./agent-rules?agent=" + encodeURIComponent(agent) })
  : "Ask an owner to review the working rules.";
