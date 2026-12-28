// A whole set-up under one name (docs/HELPERS.md): the AI, its tools, its words, its steps and its helpers. An owner makes
// it on the page Agents. The page sends only the name and the fingerprint that the person saw, and AMC takes every value
// from the signed file. So nothing here is a rule: it only shows what AMC will do.
import { html } from "../look/html.js";
import { line } from "../look/kit.js";
import { field, keepDraft, write } from "./bar.js";
import { known, modelOf, offerOf } from "./ais.js";
import { openChat } from "./flow.js";
import { isPrivate } from "./private.js";
import { setups } from "./server.js";

const LEVELS = ["off", "low", "medium", "high", "xhigh", "max"];
/** Whether one chat asks for more than its set-up gives. AMC checks the same (src/studio/chatSetup.ts). */
export function looser(id, signed, asked) {
  if (asked === signed) return false;
  if (id === "chat.helpers") return asked !== false;
  if (id === "chat.helpers.may") return asked !== "read";
  if (id === "chat.effort") return !LEVELS.includes(asked) || LEVELS.indexOf(asked) > LEVELS.indexOf(signed);
  return typeof signed !== "number" || typeof asked !== "number" || asked > signed;
}

/** Why a chat cannot start with this one now, or "". */
function hinders({ can, tune }, { provider, tools, toolNames, toolsDigest }) {
  const offer = offerOf(can, { provider });
  if (!offer || offer.refused || !offer.local && offer.credential?.configured === false) return "Its AI is not connected here.";
  if (tools !== "workspace") return "";
  if (isPrivate({ tune })) return "It works in a folder, and a private chat cannot.";
  if (!can.scope.ready || offer.tools === false) return "The folder is not ready to be used right now.";
  return toolNames && toolsDigest !== can.scope.digest ? "The tools of this folder changed. An owner signs it again on the page Agents." : "";
}

/** What stands in the chat from now on. A chat that begins as a private one stays private. One in a copy of the folder stays
 *  there when the set-up works with files, because the set-up does not say where. Without files there is no copy, and the page says so. */
function chosen({ can, tune, way, folder, settings }, setup) {
  const files = setup.tools === "workspace", copy = folder ? settings?.folderCopy : undefined;
  return { setup, ai: known(setup), web: false, without: false,
    notice: copy && !files ? `The set-up “${setup.name}” works without files, so this chat is not in the copy ${copy} any more. The copy stays as it is.` : "",
    way: files && setup.asking !== "plan" && !(setup.asking === "untrusted" && ["ask-all", "small"].includes(way)) ? way : undefined, folder: files ? can.scope.digest : null,
    work: files, settings: files && copy ? { folderCopy: copy } : {}, tune: isPrivate({ tune }) ? { "chat.private": true } : {} };
}

export const setupLines = (all, view) => all.length > 0 && html`<h3 class="c-group">Set-ups</h3>${all.map((one) => {
  const why = hinders(view, one), about = one.about === one.name ? "" : `${one.about} `, place = !view.chat && view.folderCopy ? `in the copy ${view.folderCopy}` : "with the folder";
  return line("agents", one.name, { act: "take-setup", val: one.name, off: Boolean(why), on: view.setup?.name === one.name,
    text: why || `${about}${about && /[^.!?] $/.test(about) ? "· " : ""}${modelOf(known(one))}${one.tools === "workspace" ? `, ${place}` : ""}` });
})}`;

/** The address names a set-up: the state for a new chat with it, or why there is none. */
export async function fromAddress(state, name) {
  const setup = (await setups()).find((one) => one.name === name), why = setup ? hinders(state, setup) : "There is no such set-up here.";
  return why ? { notice: `This chat starts without the set-up “${name}”. ${why}` } : chosen(state, setup);
}

/** A set-up counts from the first message, so an open chat stays as it is and a new one begins. Typed words come along. */
export async function takeSetup(api, name) {
  const setup = (await setups()).find((one) => one.name === name);
  api.shut();
  if (!setup || hinders(api.state, setup)) return api.toast(setup ? hinders(api.state, setup) : "This set-up is not here any more.");
  const { open } = api.state, words = field()?.value ?? "";
  if (open !== "new" || api.state.sent) {
    await openChat(api, "new");
    if (api.state.open !== "new" || api.state.chat || api.state.sent || api.state.pending || api.state.signedOut) return undefined;
    if (words) keepDraft(open, "");
  }
  api.draw(chosen(api.state, setup));
  if (words) { write(words); keepDraft("new", words); }
  field()?.focus();
  return api.say(`Set-up: ${name}.`);
}
