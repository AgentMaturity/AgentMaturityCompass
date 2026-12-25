// What a person chose for a new chat, until its first question is out: the AI, the web, the folder, the way, the tool programs, the
// limits and the choices of "How the AI works", or the name of a whole set-up. It stands beside the draft (bar.js) in this window only, so a reload loses nothing.
import { windowKey } from "./bar.js";
import { same } from "./ais.js";
import { startWith } from "./start.js";
import { usualWeb } from "./setup.js";

const key = () => windowKey("amc-chat-choices", "new");
const filled = (part) => Object.keys(part ?? {}).length > 0 && part;

/** The settings of a new chat that stay when its AI or its access changes. Checks and work after leaving belong to a folder.
 *  @param {object} [settings]
 *  @param {string | null} [folder] */
export const staying = ({ maxSteps, maxTokens, ...ofFolder } = {}, folder = null) =>
  ({ ...(maxSteps && { maxSteps }), ...(maxTokens && { maxTokens }), ...(folder && ofFolder) });

/** `usual`: the AI that a new chat takes by itself. It is not a choice, unless other choices were made for it. Nor is what a new
 *  chat begins with. `plain`: the person took the folder of the usual start away. */
export function keepChoices({ open, chat, can, ai, web, folder, way, beforePlan, without, settings, tune, servers, setup }, usual) {
  const id = key();
  if (!id || open !== "new" || chat || can?.demo || ai?.helperId) return;
  const begins = startWith({ can }, ai);
  // web: null stands for "wanted, and this AI cannot search". It is a choice only when it is not what this person usually wants.
  const wanted = web !== false, choseWeb = !folder && wanted !== (usualWeb(can, ai) !== false);
  const { detached, ...stays } = staying(settings, folder); // work after leaving is asked for each time
  const kept = {
    ...(ai && (filled(tune) || !usual || !same(ai, usual)) && { ai }), ...(choseWeb && { web: wanted }), ...(folder && folder !== begins.folder && { folder }),
    ...(!folder && !without && (begins.folder || begins.without) && { plain: true }), ...(way !== begins.way && { way: way ?? "usual" }), ...(way === "plan" && beforePlan === "ask-all" && { beforePlan }),
    ...(filled(stays) && { settings: stays }), ...(filled(tune) && { tune }), ...(servers && { servers }), ...(setup && { setup: setup.name })
  };
  try {
    if (filled(kept)) sessionStorage.setItem(id, JSON.stringify(kept));
    else sessionStorage.removeItem(id);
  } catch {
    // The choices still stand in this page.
  }
}

export function keptChoices() {
  try {
    const id = key(), kept = id && JSON.parse(sessionStorage.getItem(id) ?? "null");
    return kept && typeof kept === "object" ? kept : {};
  } catch {
    return {}; // no storage in this window, or somebody changed it
  }
}

export function dropChoices() {
  try {
    const id = key();
    if (id) sessionStorage.removeItem(id);
  } catch {
    // Nothing was kept then.
  }
}
