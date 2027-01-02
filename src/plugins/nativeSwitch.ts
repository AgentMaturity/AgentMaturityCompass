import { refuseAddonDecisions, NOTHING, type AddonStep } from "../skills/pluginDesk.js";
import { StepRefusal } from "../studio/localOwner.js";
import { readNativeAddons, type NativeAddon } from "./nativeAddons.js";
import { requestPluginRemove, switchPluginOff } from "./pluginApi.js";

/**
 * The switch of an add-on for AMC, for the page Add-ons (src/api/pluginAddons.ts) and `amc plugin off|on`
 * (src/plugins/pluginSwitchCommands.ts). One owner may stop an add-on at once. When it brings rules or tests, stopping it could take
 * a guard away, so people decide as they do about removing it. Switching on is always decided like an install.
 */
export const AGENT = "default";
export type SwitchDecision = "off" | "on";
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

/** Whether this becomes a request that people decide about. */
export const asksPeople = (addon: Pick<NativeAddon, "offNeedsTwo">, decision: SwitchDecision): boolean => decision === "on" || addon.offNeedsTwo;

/** `version`: the one that the person looks at; the terminal has none. */
export function nativeAddonMeant(workspace: string, id: string, decision: SwitchDecision, version?: string): NativeAddon {
  refuseAddonDecisions(workspace);
  const { broken, addons, requests } = readNativeAddons(workspace), addon = addons.find(one => one.id === id);
  if (broken) throw refuse("ADDON_LIST_BROKEN", "AMC cannot check its own list of add-ons, so it uses none of them. Run amc plugin workspace-verify in a terminal to see why.");
  if (addon === undefined) throw new StepRefusal(404, "ADDON_UNKNOWN", `There is no add-on for AMC with this name. ${NOTHING}`);
  if (version !== undefined && addon.version !== version) throw refuse("ADDON_CHANGED", "This add-on is another version now. Look at it again.");
  if (addon.off === (decision === "off")) throw refuse("ADDON_NOT_NOW", `This add-on is ${addon.off ? "off" : "on"} already.`);
  if (asksPeople(addon, decision) && requests.some(one => one.addon === id && one.action === decision && (one.state === "waiting" || one.state === "ready"))) {
    throw refuse("ADDON_NOT_NOW", "Somebody asked for this already. It waits in Approvals.");
  }
  return addon;
}

/** `asked`: hears the number of the request, when there is one. */
export function planNativeSwitch(workspace: string, id: string, decision: SwitchDecision, by: string, version?: string, asked?: (request: string) => void): AddonStep {
  const addon = nativeAddonMeant(workspace, id, decision, version), about = { kind: "amc-addon", pluginId: id, version: addon.version };
  if (!asksPeople(addon, decision)) return { row: { auditType: "ADDON_DECIDED", payload: { decision, ...about } }, run: () => { switchPluginOff(workspace, id, addon.version, AGENT); } };
  return { row: { auditType: "PLUGIN_INSTALL_REQUESTED", payload: { action: decision, ...about } }, run: () => {
    const { approvalRequestId } = requestPluginRemove({ workspace, agentId: AGENT, initiator: by, pluginId: id, action: decision });
    asked?.(approvalRequestId);
  } };
}
