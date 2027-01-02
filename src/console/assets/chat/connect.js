// No AI can answer yet, or the old one cannot any more. The sheet of look/parts/ways.js connects one, and this file goes on
// with it: the words that waited go out at once.
import { openWays } from "../look/parts/ways.js";
import { forNew, remember } from "./ais.js";
import { ask, question } from "./ask.js";
import { field } from "./bar.js";
import { takeRules } from "./flow.js";
import { helperGroup } from "./programView.js";
import { take } from "./menus.js";
import { options } from "./server.js";

/** What AMC can do now. Another window may have connected an AI meanwhile. */
async function lookAgain(api) {
  const can = await options();
  takeRules(api, can);
  return can;
}

/**
 * Opens the sheet. The words stay where they are until an AI can answer, so closing the sheet loses nothing.
 * @param {object} api
 * @param {{ way?: string, sends?: boolean, then?: Function }} how way: the one that the person needs. sends: the words in the
 *   field go out then. then: what the new AI is for, where it does not simply go on with the chat
 */
export async function connect(api, { way, sends = false, then = take } = {}) {
  const { open, fail } = api.state;
  const waiting = fail ? question(api).text : sends ? field().value.trim() : "";
  const can = await lookAgain(api);
  if (api.state.open !== open || api.state.fail !== fail) return;
  const helpers = then === take && helperGroup(api.state, sends);
  return openWays(api, { can, way, waiting, helpers, done: (ai) => goOn(api, ai, { sends, then, open, fail, waiting }) });
}

async function goOn(api, chosen, { sends, then, open, fail, waiting }) {
  await lookAgain(api);
  if (api.state.open !== open || api.state.fail !== fail || (sends && field()?.value.trim() !== waiting)) return;
  // After a new key for the same company the AI that was asked answers, and not the usual one of that company.
  const ai = fail?.ai.provider.replace("-responses", "") === chosen.provider && fail.ai.model ? fail.ai : remember(forNew(api.state.can, chosen, api.state.ai), !api.state.chat);
  await then(api, ai);
  return sends ? ask(api, field().value, api.state.files) : undefined;
}

/** Sends the words in the field in a page that knows no AI. */
export async function firstSend(api) {
  // No destination was shown beside these words, even if another window has just connected one.
  return connect(api, { sends: true });
}
