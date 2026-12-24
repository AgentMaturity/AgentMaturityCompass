// "What a yes can do": the nine kinds of action, and the one choice that an owner has here.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

const PATH = "/api/v1/policy/working-rules";
const send = (api, body) => apiNativeRequest(PATH, { method: "POST", body, nativeCsrfToken: api.me.nativeCsrfToken });

const choice = row => html`<details id="kind-change"><summary>Change this</summary>
  <form class="y-invite" data-act="previewKind" data-val="${row.actionClass}">
    <label>After a yes<select id="kind-real" name="real">
      <option value="" ${!row.forReal && html`selected`}>Only tried out</option>
      <option value="1" ${row.forReal && html`selected`}>For real</option></select></label>
    <label>Why<input type="text" id="kind-why" name="why" maxlength="500" value="${row.why ?? ""}"></label>
    <label>Look again on<input type="date" id="kind-day" name="day" value="${row.reviewBy ?? ""}"></label>
    <div class="actions"><button type="submit" class="btn">Preview change</button></div></form></details>`;

export function kindsPart(kinds, edits) {
  return html`<section class="pro block" id="kinds"><h2>What a yes can do</h2>
    ${!Array.isArray(kinds) ? html`<p>AMC cannot check the signed rules now. Ask an owner to look.</p>` : html`<dl class="y-sets">${kinds.map(row => html`<div><dt>${row.what}</dt>
      <dd><b>${row.state}</b>${row.sentence !== "It runs on its own." && html`<p>${row.sentence}</p>`}
      ${row.byFile && html`<p>Change this in the signed file. AMC has no button for it.</p>`}
      ${row.working && edits && html`<p><a class="link" href="./agent-rules?agent=default">Review working rules</a></p>`}
      ${row.why && html`<p dir="auto">Why: ${row.why}</p>`}
      ${row.lookAgain && html`<p>${row.overdue ? html`<b>This day has passed.</b> ` : ""}Look again on ${row.lookAgain}.</p>`}
      ${row.forReal !== null && edits && choice(row)}</dd></div>`)}</dl>`}</section>`;
}

/** Asks AMC what the choice would change, and shows exactly that. */
export async function previewKind(kind, api, form) {
  const fields = new FormData(form), why = fields.get("why").trim(), reviewBy = fields.get("day");
  const set = { kind, forReal: fields.get("real") === "1", ...(why && { why }), ...(reviewBy && { reviewBy }) };
  const { signed, digest, words } = await send(api, { set });
  if (signed !== false || !/^[a-f0-9]{64}$/.test(digest) || !Array.isArray(words) || !words.length || !form.isConnected) return;
  api.set({ kindWish: { set, approve: digest } });
  api.ask("Change this rule for the whole workspace?", "It affects every agent. Read each change before signing.",
    html`${words.map(line => html`<p dir="auto">${line}</p>`)}${btn("Sign this change", { act: "signKind" })}${btn("Cancel", { act: "amc-shut" })}`);
}

/** The sentence for the page, or nothing when there is no change that somebody read. */
export async function signKind(api) {
  const wish = api.state.kindWish;
  if (!wish) return "";
  api.set({ kindWish: null });
  await send(api, wish);
  api.shut();
  return "AMC signed the changed rule.";
}
