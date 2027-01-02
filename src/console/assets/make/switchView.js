import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { placeName } from "./planWords.js";
import { editPaper, introduction, locationOf, nameAndAddress, reasons } from "./switchOn.js";

const place = code => placeName(code).replace(/^the /, "The ");
export const whereOf = ai => ai.addressChange ?? `${nameAndAddress(ai)} · ${ai.onThisComputer ? "On this computer" : ai.place ? place(ai.place) : "Place not named"}`;
const pill = (text, value, on) => html`<button class="pill" type="button" data-act="switch-pick" data-val="${value}"
  aria-pressed="${String(on)}">${text}</button>`;
const field = (r, key, label, max) => html`<label class="m-field" for="sw-${r.provider}-${key}">${label}
  <input id="sw-${r.provider}-${key}" name="${r.provider}-${key}" data-switch-field="${r.provider}:${key}" maxlength="${max}" value="${r[key]}" autocomplete="off"></label>`;
const tick = (name, text, on, fixed = false) => html`<label class="switch-choice"><input id="sw-${name}" name="sw-${name}" type="checkbox"
  data-switch-check="${name}"${on && html` checked`}${fixed && html` disabled`}>${text}</label>`;

function row(s, r) {
  const where = locationOf(r, s.place);
  const places = [...new Set([s.place, ...s.places, "US"])];
  return html`<section class="switch-row">
    ${tick(r.provider, nameAndAddress(r) + (r.project ? " · This agent’s AI" : "") + (r.onThisComputer ? " · On this computer" : ""), r.chosen)}
    ${r.chosen && !r.onThisComputer && html`<p>Where does it answer?</p>
      <div class="pills" role="group" aria-label="Where does ${r.name} answer?">
      ${[...places, "another", "unknown"].map(id => pill(id === "another" ? "Another place" : id === "unknown" ? "I do not know" : place(id),
        r.provider + ":where:" + id, id === r.where))}</div>
      ${r.where === "another" && field(r, "code", "Two-letter country code or a place AMC knows", 128)}
      ${where === "unknown" ? html`<p>Then AMC cannot allow it.</p>` : (r.where === "another" || where && where !== s.place) && html`<p>What allows that?</p>
        <div class="pills" role="group" aria-label="What allows that?">${Object.entries(reasons).map(([id, text]) => pill(text, r.provider + ":kind:" + id, id === r.kind))}</div>
        ${field(r, "reference", "Which one?", 200)}${field(r, "reviewedBy", "Who checked it?", 120)}`}`}</section>`;
}

export function aiPaper({ place: here, ais, practice, deviceModel, byHand, added = [], changed = [], removedNames = [] }) {
  if (byHand) return html`<p>An operator wrote this list. Check the destinations under Plan activation.</p>`;
  return html`<article class="paper switch-paper"><p>The records stay on this computer, in ${placeName(here)}.</p>
    <p>${ais.length || practice || deviceModel ? "These AIs may be asked:" : "No AI may be asked."}</p>
    <ul>${ais.map(a => html`<li>${added.includes(a.provider) ? html`<strong>New</strong> · ` :
      changed.includes(a.provider) && html`<strong>Changed</strong> · `}${whereOf(a)}${a.basisKind && html` · ${reasons[a.basisKind] ?? a.basisKind}${a.reference && html` · ${a.reference} · Checked by ${a.reviewedBy}`}`}</li>`)}
      ${practice && html`<li>AMC’s practice AI · On this computer</li>`}${deviceModel && html`<li>Built-in model · Reviewed examples only</li>`}</ul>
    ${removedNames.length > 0 && html`<p>No longer allowed: ${removedNames.join(", ")}</p>`}
    <p>Every other AI is refused, for every agent here. Tools and pages on the network stay closed.</p></article>`;
}
function paper(s, edit) {
  if (edit) return html`${aiPaper(edit)}${edit.ask && html`<p>Other people say yes before this counts. Until then the present list stays.</p>`}`;
  if (s.stage) return html`<p>The places and AIs stay as they are.</p>${aiPaper({ ...s.stored, place: s.place })}`;
  return html`${aiPaper({ place: s.place, practice: s.practice, deviceModel: s.device || s.stored?.deviceModel,
    ais: s.rows.filter(r => r.chosen).map(r => ({ ...r, place: locationOf(r, s.place), basisKind: locationOf(r, s.place) !== s.place && r.kind })) })}
    ${!s.editing && html`<p class="tiny">The list of AIs counts as soon as you save it. The other rules count after the others said yes.</p>`}`;
}

const questions = {
  start: s => html`<p>${introduction(s)}</p>${s.existing && !s.stage && html`<p>The places and AIs stay as they are.</p>${aiPaper({ ...s.stored, place: s.place })}`}
    ${!s.strict && html`<p class="tiny">Not now? The plan stays in the record. To switch it on later, you ask for approval again.</p>`}`,
  place: s => html`<p>AMC cannot check this. Your answer stays in the record with your name.</p>
    <div class="pills">${s.places.map(id => pill(place(id), "place:" + id, s.place === id))}</div>
    ${!s.places.length && html`<p>Add a place to this plan first.</p>`}
    <details><summary>The records are kept somewhere else</summary>
      <p>Ask the operator to set up storage, then open this plan again.</p>
      ${cmd("amc residency status", "Check the current list.")}${cmd("amc residency profile --out .amc/residency/profile.yaml", "Export an active plan’s profile.")}
      ${cmd("amc residency init --file <yaml>", "Sign the operator’s list.")}</details>`,
  ais: s => html`${!s.rows.length && html`<p>No AI is connected yet. You can allow one later under House rules.</p>`}
    ${s.rows.map(r => row(s, r))}
    ${tick("practice", "AMC's practice AI, for tests. It answers on this computer.", s.practice, s.editing)}
    ${s.onDevice && tick("device", "The built-in model, for reviewed examples on this Mac.", s.device)}`,
  paper
};

export function switchView(s) {
  const title = { start: s.strict ? "Switch the rules on" : "Switch these rules on?", place: "Where does this computer stand?",
    ais: "Which AIs may agents ask here?", paper: "Is this right?" }[s.step];
  const edit = s.editing && s.step === "paper" ? editPaper(s) : null;
  const action = edit?.ask ? "I checked this. Ask them" : s.step === "start" ? "Switch them on" : s.step === "paper" ? s.editing ? "I checked this. Save it" : "I checked this. Save it and ask the others" : "Next";
  return html`<div class="switch-on"><h2 tabindex="-1">${title}</h2>
    ${s.step !== "start" && !s.editing && html`<p class="tiny">Switch on for every agent${s.step !== "place" && s.place && " · " + place(s.place)}</p>`}
    ${questions[s.step](s, edit)}${s.error && html`<p role="alert">${s.error}</p>`}
    <div class="actions">${s.step !== "start" && btn("Back", { act: "switch-back", quiet: true })}
      ${btn(action, { act: "switch-next", go: true })}
      ${s.step === "start" && !s.strict && btn("Not now", { act: "switch-later", quiet: true })}
      ${btn("Close", { act: "amc-shut", quiet: true })}</div></div>`;
}
