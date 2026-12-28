/**
 * "Open web pages here": one paper for everything that a page needs before a yes opens it. The site gets on the signed list,
 * the House rule for reaching the network lets a yes count for real, and when the owner wants it, their own yes is enough. Each
 * part is signed the way it always is (listChange.ts, workingRules.ts, ownYes.ts), one after the other. When one stops,
 * the parts before it count, and none of them alone opens a page without a yes.
 */
import { forReal, RulesConflict, switchRules, type RulesPreview } from "../governor/workingRules.js";
import { networkToolRefused } from "../residency/checkEgress.js";
import { sha256Hex } from "../utils/hash.js";
import { rulesNow } from "./commandsOn.js";
import { changeList, ListRefusal, type ListChangeInput, type ListPreview, type ListSigned } from "./listChange.js";
import { previewOwnYes, signOwnYes } from "./ownYes.js";
import { editSite, siteName, sitesView } from "./siteRules.js";

const KIND = "NETWORK_EXTERNAL";
type Change = Omit<ListChangeInput, "edit"> & { readonly confirmOwner: () => Promise<void>; /** Agents search with this site and open none of its pages. */ readonly search?: boolean };
const changedMeanwhile = (cause?: unknown): ListRefusal => new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.", cause);

/** Whether a yes only tries out the network here, so that no page would open. */
const pagesOnlyTried = (workspace: string): boolean => !forReal(rulesNow(workspace).governor().policy.actions.find(({ actionClass }) => actionClass === KIND));

/** Without `approve` it says what would change. The digest covers all parts, so the owner signs what stood on the page. */
export async function letPagesOpen(input: Change & { readonly terminal?: true }, site: string, ownYes: boolean): Promise<ListPreview | ListSigned> {
  const { workspace, ownerId, checkOwner, approve } = input, name = siteName(site);
  const list = (more: Partial<ListChangeInput> = {}) => changeList({ ...input, approve: undefined, edit: editSite(workspace, { name, on: true, for: input.search ? "search" : "pages" }), signsNext: ownYes ? ["web"] : [], outcomeOf: () => input.search ? "AMC asks before each search and shows its words." : "AMC asks before each page and shows its whole address.", ...more });
  const house = async (yes?: string) => {
    try { return await switchRules({ workspace, ownerId, checkOwner, set: { kind: KIND, forReal: true }, ...(yes === undefined ? {} : { approve: yes }) }); }
    catch (error) { throw error instanceof RulesConflict ? new ListRefusal(error.code === "RULES_CHANGED" || error.code === "RULES_NOT_TRUSTED" ? error.code : error.code === "SWITCH_STOPPED" ? "CHANGE_STOPPED" : "NOT_POSSIBLE", error.message, error) : error; }
  };
  const again = () => ({ rules: rulesNow(workspace), kinds: ["web"] as const, on: true, fenced: true, terminal: input.terminal });
  checkOwner();
  if (networkToolRefused(workspace, `https://${name}/`)) throw new ListRefusal("NOT_POSSIBLE", "The rules about where data may go do not allow this site.");
  const { tools, toolsDigest } = rulesNow(workspace), adds = tools === null || !sitesView(tools)[input.search ? "search" : "pages"].includes(name), opens = pagesOnlyTried(workspace);
  if (!adds && !opens && !ownYes) throw new ListRefusal(approve === undefined ? "NOTHING_TO_CHANGE" : "RULES_CHANGED", approve === undefined ? input.search ? "Agents can search with this site already." : "A yes opens the pages of this site already." : "It changed while you were reading. Open it again.");
  const first = adds ? await list() as ListPreview : null, second = opens ? await house() as RulesPreview : null, third = ownYes ? previewOwnYes(again()) : null;
  // The sentence of a kind is left out: it speaks of the rules without the other two parts of this paper. The point below says what changes.
  const seen: ListPreview = { signed: false, ...(third === null || input.terminal ? {} : { password: true as const }),
    digest: sha256Hex([name, toolsDigest, first?.digest, second?.digest, third?.digest].join(":")),
    words: [...first?.words ?? [], ...(second === null ? [] : second.words.slice(second.kinds.length)), ...third?.words ?? []],
    weaker: [...first?.weaker ?? [], ...(second === null ? [] : ["A yes for reaching the network counts for real here. Until now AMC only tried such a step out."]), ...third?.weaker ?? []],
    also: [...first?.also ?? [], ...(third === null ? [] : ["Your own yes does not count for work that goes on after you leave."])] };
  if (approve === undefined) return seen;
  if (approve !== seen.digest) throw changedMeanwhile();
  if (seen.weaker.some((point) => input.confirmed?.includes(point) !== true)) throw new ListRefusal("CONFIRM_WEAKER", "This makes AMC less strict. Confirm each point first.");
  if (seen.password) await input.confirmOwner();
  if (rulesNow(workspace).toolsDigest !== toolsDigest) throw changedMeanwhile();
  let signed: { readonly eventId: string } | null = null, listDigest = toolsDigest ?? "";
  try {
    if (first !== null) { const done = await list({ approve: first.digest }) as ListSigned; signed = done; ({ listDigest } = done); }
    // The words of the House rule name the tools of the list, and that list is new now. The change itself is the same single switch.
    if (second !== null) {
      const preview = first === null ? second : await house() as RulesPreview;
      if (rulesNow(workspace).toolsDigest !== listDigest) throw changedMeanwhile();
      signed = await house(preview.digest) as { readonly eventId: string };
    }
    if (third !== null) signed = { eventId: await signOwnYes(input, third, again) };
  } catch (error) {
    if (signed === null || (error instanceof ListRefusal && error.code === "CHANGE_STOPPED")) throw error;
    throw new ListRefusal("CHANGE_STOPPED", "One part of this change counts now, and the rest stopped. Open it again to finish it.", error);
  }
  return { ...seen, signed: true, eventId: signed!.eventId, listDigest };
}
