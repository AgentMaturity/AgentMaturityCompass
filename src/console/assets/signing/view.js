import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { group, lede } from "../look/parts/facts.js";
import { table } from "../look/parts/table.js";

const SHOWS = "A signature shows that nobody changed a record later. It does not show that the record is right.";
const REASONS = [["NOTARY_UNREACHABLE", "It does not answer."], ["NOTARY_KEY_MISMATCH", "It uses another key than the one that you chose."],
  ["NOTARY_ATTESTATION_LEVEL", "Its key does not lie in a protected chip, and your rules ask for that."], ["NOTARY_ATTESTATION_CLOCK_SKEW", "Its clock differs too much from the clock here."]];
const why = (reasons = []) => REASONS.find(([code]) => reasons.some((reason) => String(reason).startsWith(code)))?.[1] ?? "Its answer did not pass the check.";

function top({ signature, trust }) {
  if (!signature?.valid) return lede("AMC cannot check who signs here.", "Look at this first.", "The file that says who signs has no valid signature. AMC does not rely on it.");
  if (trust?.mode !== "NOTARY") return trust?.ok ? lede("AMC signs the records.", "The keys lie on this computer.", SHOWS) : lede("AMC cannot check who signs here.", "Look at this first.", SHOWS);
  return trust.ok ? lede("A second signer works with AMC.", "It answers, and its key is the one that you chose.", SHOWS)
    : lede("The second signer does not work.", "What needs its signature waits.", why(trust.reasons));
}

const day = (at) => new Date(at).toLocaleDateString("en-GB", { dateStyle: "long" });
const age = ({ since, before }) => since === null ? "The first key" : html`${day(since)}<br><span class="soft">${before === 1 ? "One key" : `${before} keys`} before it</span>`;
const key = (one) => [html`${one.signs.map((words, at) => at ? words[0].toLowerCase() + words.slice(1) : words).join(", ")}`, html`${one.place}`, age(one), html`<code class="k-print">${one.fingerprint.slice(0, 16)}</code>`, btn("Save public key", { act: "key-save", val: one.fingerprint, quiet: true })];

function keys({ sees, keys: set }) {
  if (!sees) return html`<section class="block"><h2>The keys</h2><p>An owner or an auditor sees them here.</p></section>`;
  return html`<section class="block"><h2>The keys</h2><p class="soft">With the public half, somebody else can check a signature. Nobody can sign with it. The private half does not leave its place.</p>
    ${!set.complete && html`<p class="s-problem" role="alert">A part of the keys is missing or does not fit. Type <code>amc keys list</code> to see what is wrong.</p>`}
    ${table(["Signs", "Where the key lies", "In use since", "Fingerprint", ""], set.keys.map(key))}
    ${cmd("amc keys export-public --purpose ledger-row", "The public half with a signed note that AMC holds the other half.")}
    ${group("key-change", "Make a new key or withdraw an old one", html`<p>This needs the password of the key store, so it works only in the terminal. Old records still check with the old key.</p>
      <p>This makes a new key. The old key signs that the new one takes its place.</p>${cmd("amc keys rotate --purpose artifact-seal", null)}
      <p>This withdraws an old key that somebody else may have. Take its whole fingerprint from <code>amc keys list</code>.</p>${cmd("amc keys revoke --purpose artifact-seal --key-id <fingerprint> --reason key-compromise", null)}`)}</section>`;
}

const WALL = {
  up: ["Agents and keys stand apart, as an owner says.", "The signed file of the workspace says that no agent can reach the keys. AMC goes by that file and does not test it."],
  down: ["Agents can reach the keys.", "The signed file of the workspace says so. AMC marks every run as not valid until the two are apart."],
  unknown: ["AMC does not know if agents can reach the keys.", "It cannot check the signature of the file that says so. AMC does not count such a run as valid."]
};
const wall = ({ sees, keys: set }) => sees && html`<section class="block"><h2>${WALL[set.wall][0]}</h2><p>${WALL[set.wall][1]}</p></section>`;

const second = ({ status: { trust } }) => html`<section class="block"><h2>${trust?.mode === "NOTARY" ? "The second signer" : "A second signer"}</h2>
  <p>AMC can let another program sign the list of all records, certificates, copies and releases. That program has a key of its own and runs where no agent can reach it. AMC still signs each single record.</p>
  <p>Both programs need the same secret, so they are set up together, by somebody who runs servers. <a class="link" href="https://github.com/AgentMaturity/AgentMaturityCompass/blob/main/docs/NOTARY.md" target="_blank" rel="noreferrer">Read how</a></p>
  ${cmd("amc trust status", "Shows who signs, in the terminal.")}</section>`;

export const render = (s) => html`${top(s.status)}${keys(s)}${wall(s)}${second(s)}
  ${(s.status.trust?.mode === "NOTARY" || !s.status.signature?.valid) && html`<section class="block pro">${group("key-details", "Details of this check", html`<p class="soft">One moment.</p>`)}</section>`}`;
