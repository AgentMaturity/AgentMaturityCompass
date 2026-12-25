// "No, because …" and "Yes, and …": an answer with words for the AI. The words go the way of every answer in Approvals and stand in the signed
// decision. The field has an id, so the frame keeps what a person typed when it draws the page again.
import { html } from "../look/html.js";

const fieldId = id => "c-why-" + id;

/** `binding` names the request that the person read, `slot` is what the page keeps about it. */
export function noButton(id) {
  return html`<button type="button" class="btn quiet" data-act="whynot" data-val="${id}">No, because …</button>`;
}
export const remarkButton = id => html`<button type="button" class="btn quiet" data-act="tellit" data-val="${id}">Yes, and tell it …</button>`;
export function remarkForm(id, binding, slot) {
  return html`<form class="c-why" data-act="decide" data-val="yes" data-request="${id}" data-binding="${binding}">
    ${slot.note && html`<p role="alert">${slot.note}</p>`}
    <label for="${fieldId(id)}">What should the AI know? It reads this after the step.</label>
    <input type="text" id="${fieldId(id)}" name="reason" maxlength="1000" autocomplete="off" required value="${slot.words || ""}">
    <p class="small">The yes counts for this step only. Your words also go into the record with your name. Write no passwords here.</p>
    <div class="actions"><button type="submit" class="btn">Yes, once</button>
      <button type="button" class="btn quiet" data-act="tellit" data-val="${id}">Go back</button></div></form>`;
}

/** `stops`: this work goes on without a person, so a no ends it and no AI reads the words. */
export function noForm(id, binding, slot, stops) {
  return html`<form class="c-why" data-act="decide" data-val="no" data-request="${id}" data-binding="${binding}">
    ${slot.note && html`<p role="alert">${slot.note}</p>`}
    <label for="${fieldId(id)}">Why not, or what instead?${!stops && " The AI reads this."}</label>
    <input type="text" id="${fieldId(id)}" name="reason" maxlength="1000" autocomplete="off" value="${slot.words || ""}">
    <p class="small">${stops ? "This work stops here. Your words go into the record with your name." : "It also goes into the record with your name."} Write no passwords here.</p>
    <div class="actions"><button type="submit" class="btn">Say no</button>
      <button type="button" class="btn quiet" data-act="whynot" data-val="${id}">Go back</button></div></form>`;
}

/** Opens the field, or closes it again. The focus goes where the person works next. */
const words = (act, kind) => (id, _button, api) => {
  const slot = api.state.decisions?.[id];
  if (!slot?.screen || slot.sending || slot.result) return;
  const saying = slot.saying ? false : kind;
  api.draw({ decisions: { ...api.state.decisions, [id]: { ...slot, saying, note: "", words: "" } } });
  const next = saying ? document.getElementById(fieldId(id)) : document.querySelector(`[data-act="${act}"][data-val="${CSS.escape(id)}"]`);
  next?.focus({ preventScroll: !saying });
};
export const whynot = words("whynot", "no"), tellit = words("tellit", "yes");
