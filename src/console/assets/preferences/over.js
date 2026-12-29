// "Look over my set-up": what is missing, too open or not used, in at most five lines with one button each. It only reads
// what the pages behind the buttons read too, and gives no grade. A read that fails says nothing.
import { apiGet, apiNativeRequest } from "../api.js";
import { madeUp, PLAN, PROGRAMS, SMALL, usable } from "../chat/ais.js";
import { headWords } from "../folders/card.js";
import { readApi } from "../hpKit.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { earlierFolder, reviewWorking } from "../self/parts.js";
import { canMeasure } from "./facts.js";

const MOST = 5, DAYS = 30;
const quiet = (reading) => reading.catch(() => null);

function connected(ais) {
  return ais.start?.ais?.length || ais.providers?.some(({ id, credential, models, refused }) =>
    credential?.configured || (!refused && (id === PLAN || (id === SMALL && models?.length))))
    || (ais.providers && usable(ais).some(ai => !madeUp(ai)));
}

/** The Settings page is already open while this check asks the same programs as the chat's AI chooser. */
async function chatOptions(me) {
  const ais = await apiNativeRequest("/api/v1/native-tasks/options");
  if (connected(ais)) return ais;
  const offered = ais.providers?.filter(({ id, refused }) => !refused && Object.hasOwn(PROGRAMS, id));
  if (!offered?.length) return ais;
  const { programs } = await apiNativeRequest("/api/v1/a4/connections/keys", {
    method: "POST", nativeCsrfToken: me.nativeCsrfToken, body: { action: "programs" }
  });
  return programs.some(({ provider, models }) => models?.length && offered.some(({ id }) => provider === id)) ? null : ais;
}

export const over = {
  id: "over",
  async load(me) {
    if (me.thisComputer) return null;
    const mine = (read) => owner(me) ? quiet(read()) : null;
    const [ais, copy, rules, house, folder, guard, people] = await Promise.all([
      quiet(chatOptions(me)), canMeasure(me) ? quiet(apiGet("/ops/backup/status")) : null,
      mine(() => readApi("/api/v1/policy/ai-rules")), mine(() => readApi("/api/v1/console/house-rules")), mine(() => apiNativeRequest("/api/v1/folders/here")),
      mine(() => readApi("/api/v1/guardrails/list")), mine(() => apiGet("/users"))
    ]);
    return { ais, copy, rules, house, folder, guard, people };
  }
};

/** The most important first. */
function overLines({ ais, copy, rules, house, folder, guard, people }) {
  const line = (title, text, name, to) => ({ title, text, control: btn(name, typeof to === "string" ? { to } : to) });
  const found = [];
  if (rules?.problem) found.push(line("AMC cannot use the rules here", rules.problem, "Look at the rules", "./ai-rules"));
  else if (rules?.earlier) found.push({ title: earlierFolder, text: rules.earlier, control: reviewWorking(true) });
  else if (rules?.closed?.open > 0) found.push(line("Some files that usually hold secrets are open", "Under Secret files, choose Close them.", "Look at the rules", "./ai-rules"));
  if (folder && !folder.words && (folder.items?.length > 0 || folder.blocks) && folder.state !== "trusted") found.push(line("This folder is not trusted", `${headWords(folder)} Nothing of it counts until you trust the folder.`, "Look at the folder", "./folders"));
  if (ais && !connected(ais)) {
    found.push(line("No AI is connected", "AMC holds no key for an AI. Connect one, or use an AI that runs on this computer.", "Connect an AI", "./integrations?view=ais"));
  }
  const two = Object.values(house?.approvals?.kinds ?? {}).filter((kind) => kind.twoPeople), able = people?.users?.filter(({ status, roles }) => status === "ACTIVE" && roles.some((role) => two.some((kind) => kind.roles.includes(role))));
  if (two.length > 0 && able?.length === 1) found.push(line("Nobody else can say yes", "Your rules want a yes from two people for bigger actions. You are the only one here who can give one, so such an action cannot go on.", "Invite someone", "./users"));
  const days = copy?.lastBackupTs ? Math.floor((Date.now() - copy.lastBackupTs) / 86_400_000) : null;
  if (copy && (copy.lastBackupTs === null || days > DAYS)) {
    found.push(line(days === null ? "There is no copy of your records" : "Your copy is old", `${days === null ? "AMC finds none among its last 500 seals." : `The last one is ${days} days old.`} When this computer breaks, the records are gone.`, "How to make a copy", { act: "copies-how" }));
  }
  if (guard?.untrustedInputGuard === "off") found.push(line("No extra question after a stranger’s text", "A web page can hold orders for an AI. In Claude Code and Gemini CLI, AMC does not ask you again after the AI read one.", "Look at it", "./settings#rules"));
  const limits = house?.limits?.everyAgent;
  if (limits && limits.dollarsPerDay === null) found.push(line("No limit in money", `An agent may use ${limits.tokensPerDay === null ? "as many tokens as it wants" : `${limits.tokensPerDay.toLocaleString("en-US")} tokens`} in a day, whatever they cost.`, "Set a limit", "./house-rules"));
  return found.slice(0, MOST);
}

/** One line over the settings. It opens when a person wants to see what AMC found. */
export function overView(data, lines) {
  if (data === null) return false;
  if (data === undefined) return html`<p class="s-over" role="status">Looking over your set-up…</p>`;
  const found = overLines(data);
  if (found.length === 0) return html`<p class="s-over">AMC looked over your set-up. Nothing needs you.</p>`;
  return html`<details class="s-over" id="set-over"><summary>AMC looked over your set-up. ${found.length === 1 ? "One thing is" : `${found.length} things are`} worth a look.</summary>${lines(found)}</details>`;
}
