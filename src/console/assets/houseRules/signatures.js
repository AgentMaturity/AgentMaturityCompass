// "Signatures": which acts need a yes with password and a written meaning. An owner can ask for one more here. Taking one
// away needs the terminal, and AMC refuses it here whatever this page sends.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";

const either = new Intl.ListFormat("en", { type: "disjunction" }), all = new Intl.ListFormat("en");
const names = { OWNER: "owner", APPROVER: "approver", AUDITOR: "auditor", OPERATOR: "operator", VIEWER: "viewer" };

const row = (act, edits) => html`<div><label class="y-pick"><input type="checkbox" name="add" id="sign-${act.select.replaceAll(":", "-")}" value="${act.select}"
    ${act.needs && html`checked`} ${(act.needs || !edits) && html`disabled`}>${act.what}</label>
  ${act.needs && html`<p dir="auto">Under the signature: ${either.format(act.meanings)}.${act.roles && ` Signed by an ${either.format(act.roles.map(role => names[role] ?? role))}.`}
    ${act.organisation && " Your organisation asks for it."}${act.byKind && ` It needs one because of “${act.byKind}”.`}</p>`}</div>`;

export function signaturesPart(rules, edits) {
  if (!rules) return "";
  const open = edits && rules.state !== "not signed" && rules.acts.some(act => !act.needs);
  return html`<section class="pro block" id="signatures"><h2>Signatures</h2>
    ${rules.state === "not signed" ? html`<p>AMC cannot check the signing rules, so it records no yes now. Ask an owner to look.</p>${cmd("amc esign policy show", "What is wrong with the signing rules.")}` : html`
    <p>An act with a tick needs a yes with a password and a written meaning.${rules.setOn && ` These rules were last set ${rules.setOn === "page" ? "here" : "in a terminal"}.`}</p>
    <form class="y-invite" data-act="previewSignatures"><fieldset><legend>Which acts need a signature?</legend>${rules.acts.map(act => row(act, open))}</fieldset>
      ${open && html`<fieldset><legend>What may stand under the new ones?</legend>${rules.meanings.map(({ id, label }) => html`<label class="y-pick">
        <input type="checkbox" name="meanings" id="means-${id.replace(":", "-")}" value="${id}" ${id === "approval" && html`checked`}>${label}</label>`)}</fieldset>
      <div class="actions"><button type="submit" class="btn">Ask for these signatures</button></div>`}</form>
    ${edits && cmd("amc esign policy install", "Taking a signature away needs the terminal.")}`}</section>`;
}

export function previewSignatures(api, form) {
  const { signatures } = api.state.house, picked = name => new FormData(form).getAll(name);
  const add = picked("add"), meanings = picked("meanings");
  if (!add.length) return api.toast("Tick an act first.");
  if (!meanings.length) return api.toast("Choose what may stand under the signature.");
  api.set({ signatureWish: { add, meanings, expected: signatures.digest } });
  const words = rows => rows.map(({ what, label }) => what ?? label);
  api.show(html`<h2 tabindex="-1">Ask for ${add.length === 1 ? "this signature" : "these signatures"}?</h2>
    <ul>${words(signatures.acts.filter(({ select }) => add.includes(select))).map(what => html`<li>${what}</li>`)}</ul>
    <p dir="auto">From now on each yes to ${add.length === 1 ? "this act" : "these acts"} needs a password and one of these words: ${all.format(words(signatures.meanings.filter(({ id }) => meanings.includes(id))))}.
      Questions that wait already keep their old rule. Only the terminal can take a signature away.</p>
    <form data-act="addSignatures"><label class="field-in" for="sign-word">Your password</label>
      <input id="sign-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn go">Ask for a signature</button>${btn("Not now", { act: "amc-shut" })}</div></form>`, { label: "Confirm the signatures", look: "ask" });
}

/** The sentence for the page, or nothing while the person can try the password again. */
export async function addSignatures(api, form) {
  const wish = api.state.signatureWish, field = form.elements.password, password = field.value;
  field.value = "";
  if (!wish || !password) return "";
  try {
    await apiNativeRequest("/api/v1/policy/signatures", { method: "POST", body: { ...wish, password }, nativeCsrfToken: api.me.nativeCsrfToken });
  } catch (error) {
    if (/^(PASSWORD_|TOO_MANY_)/.test(error.code)) { api.toast(error.message, { stay: true }); field.focus(); return ""; }
    if (!/^(SIGN|NOBODY_|RULES_|ACCOUNT_|READ_ONLY|VAULT_LOCKED|INPUT_INVALID)/.test(error.code) || !error.message) throw error;
    api.set({ signatureWish: null });
    api.shut();
    return error.message;
  }
  api.set({ signatureWish: null });
  api.shut();
  return "AMC signed the new rules. New questions for these acts need a signature.";
}
