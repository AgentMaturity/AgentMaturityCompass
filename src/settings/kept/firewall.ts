/** `.amc/firewall/policy.json`: how strict the filter is that reads what goes to an AI and what comes back. */
import YAML from "yaml";
import { configWeakenings } from "../../domains/operatingProfiles/operatingProfileActivation.js";
import { inspectRuntimeFirewallPolicy, validateRuntimeFirewallPolicy, type RuntimeFirewallPolicy } from "../../runtime/firewall.js";
import { firewallPolicyBytes, FirewallPolicyChanged, firewallPolicyDigest, writeRuntimeFirewallPolicyForHandler } from "../../runtime/firewallPolicyAsync.js";
import { keeper, type KeptSetting } from "./keeper.js";

const kind = (at: string, title: string, help: string, find: string): KeptSetting => ({ at: `rules.${at}`, group: "rules", title, help, find, pro: true, takesEffect: "now", control: { kind: "switch", default: true } });
const level = (at: string, title: string, help: string, start: number): KeptSetting => ({ at: `thresholds.${at}`, group: "rules", title, help, find: "filter firewall strict level risk threshold",
  pro: true, takesEffect: "now", control: { kind: "number", min: 1, max: 100, default: start } });

/** A refusal in words for the owner. */
class FilterRefused extends Error {}
const KINDS = ["promptInjection", "secretExposure", "destructiveAction", "piiLeakage", "payloadAnomaly"] as const;

export const firewallKeeper = keeper<RuntimeFirewallPolicy>({
  file: ".amc/firewall/policy.json", make: "amc firewall enable",
  settings: {
    "filter.warn-from": level("warnAt", "Warn from this risk", "Each text that goes to an AI or comes back gets a number for its risk, 0 to 100. From this number on AMC warns.", 30),
    "filter.refuse-from": level("blockAt", "Refuse from this risk", "From this number on AMC refuses the text, when the filter is set to Block. Otherwise it writes down that it would have.", 70),
    "filter.injection": kind("promptInjection", "Look for hidden orders", "Text that tells an AI to forget its rules.", "filter firewall prompt injection jailbreak ignore instructions"),
    "filter.keys": kind("secretExposure", "Look for keys and passwords", "Text that speaks of keys, passwords or tokens.", "filter firewall secret token credential"),
    "filter.destroy": kind("destructiveAction", "Look for orders to delete", "Text that asks to delete, wipe or move something and names no approval.", "filter firewall destructive drop wipe"),
    "filter.personal": kind("piiLeakage", "Look for personal data in answers", "Mail addresses and numbers of cards in what an AI answers.", "filter firewall pii privacy email card"),
    "filter.long": kind("payloadAnomaly", "Look for very long text", "Text that is much longer than usual.", "filter firewall payload size anomaly")
  },
  read: workspace => {
    const { integrity, policy, reason } = inspectRuntimeFirewallPolicy(workspace);
    if (integrity === "uninitialized") return null;
    if (integrity !== "trusted" || policy === null) throw new Error(reason);
    return { bytes: firewallPolicyBytes(policy), digest: firewallPolicyDigest(policy), signedAt: Date.parse(policy.updatedAt) };
  },
  // The two levels can change together, so their order is checked with the whole change and not here.
  parse: bytes => {
    const read = YAML.parse(bytes.toString("utf8")) as RuntimeFirewallPolicy, { warnAt, blockAt } = read.thresholds;
    return { ...validateRuntimeFirewallPolicy({ ...read, thresholds: { warnAt: Math.min(warnAt, blockAt), blockAt } }), thresholds: read.thresholds };
  },
  digestOf: bytes => firewallPolicyDigest(YAML.parse(bytes.toString("utf8")) as RuntimeFirewallPolicy),
  weakenings: configWeakenings.firewall,
  sign: (workspace, bytes, seen, { checkOwner, note }) => {
    const { mode, enabled, failClosedOnMissingPolicy, thresholds, rules } = YAML.parse(bytes.toString("utf8")) as RuntimeFirewallPolicy;
    if (thresholds.warnAt > thresholds.blockAt) throw new FilterRefused("The first number must not be higher than the second.");
    if (KINDS.every(name => !rules[name])) throw new FilterRefused("Then the filter lets everything pass. Set it to Observe, if you want that.");
    return writeRuntimeFirewallPolicyForHandler({ workspace, mode, enabled, failClosedOnMissingPolicy, thresholds, rules, seen, beforePublish: note }, () => { checkOwner(); return true; });
  },
  refusal: error => error instanceof FilterRefused || error instanceof FirewallPolicyChanged ? error.message : null
});
