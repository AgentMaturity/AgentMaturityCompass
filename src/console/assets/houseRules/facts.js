import { nameAndAddress } from "../make/switchOn.js";
import { time } from "../self/facts.js";

export const rules = {
  asks: { title: "Questions to an AI in one day", question: "How often may one agent ask an AI in one day?", choices: [500,1000,5000] },
  small: { title: "Small changes in one day", question: "How many small changes may one agent make in one day?", choices: [50,200,1000] },
  big: { title: "Commands and bigger changes in one day", question: "How many commands and bigger changes may one agent make in one day?", choices: [5,50,300] },
  tokens: { title: "Tokens in one day", question: "How many tokens may one agent use in one day?", choices: [5e6,20e6,100e6,500e6] }
};

export const least = key => key === "asks" || key === "tokens" ? 1 : 0;
export const number = n => n >= 1e6 && n % 1e6 === 0 ? `${(n / 1e6).toLocaleString("en-GB")} million` : n.toLocaleString("en-GB");

export function common(house) {
  const entry = house?.limits;
  return entry?.state === "signed" ? entry.everyAgent : null;
}

export function limits(config) {
  const daily = config?.budgets?.perAgent?.default?.daily;
  if (!daily) return {};
  return { asks: daily.maxLlmRequests, tokens: daily.maxLlmTokens, small: daily.maxToolExecutes?.WRITE_LOW, big: daily.maxToolExecutes?.WRITE_HIGH };
}

export function change(config, key, value) {
  if (!Object.hasOwn(rules, key) || !Number.isSafeInteger(value) || value < least(key))
    throw new RangeError("This number does not work here.");
  const { budgets } = config;
  const updated = structuredClone(budgets.perAgent.default);
  const { daily } = updated;
  if (key === "asks") daily.maxLlmRequests = value;
  else if (key === "tokens") daily.maxLlmTokens = value;
  else daily.maxToolExecutes[key === "small" ? "WRITE_LOW" : "WRITE_HIGH"] = value;
  return { ...config, budgets: { ...budgets, perAgent: { ...budgets.perAgent, default: updated } } };
}

export function toolsText(tools) {
  if (tools?.state === "not signed") return "AMC cannot check the list of tools. Until it is signed again, no tool works.";
  if (tools?.state !== "signed" || !Number.isInteger(tools.count)) return "AMC cannot read the list of tools now.";
  return `An agent works only with tools on the signed list. It holds ${tools.count} tool${tools.count === 1 ? "" : "s"}.`;
}

/** `named`: the page lists the AIs by name below, so their addresses say nothing more. */
export function destinations(places, named = false) {
  if (!places || places.state === "not signed") return "AMC cannot check where data may go.";
  const limit = places.limited ? "Rules limit where data may go." : "There is no limit on destinations in these rules.";
  return places.state === "signed" && places.hosts.length && !named
    ? `${limit} AMC lists ${places.hosts.join(", ")}. A listing alone does not give access.` : limit;
}

export function traffic(filter) {
  if (filter?.state === "missing") return "The traffic filter has not been set up.";
  if (filter?.state !== "signed") return "AMC cannot check the traffic filter.";
  return ({ observe: "The filter only watches.", warn: "The filter warns about risky traffic.",
    block: "The filter blocks traffic that breaks its rules.", disabled: "The traffic filter is off." })[filter.mode] ?? "AMC cannot tell how the filter works.";
}

export function validDiff(diff) {
  return Array.isArray(diff?.files) && diff.files.length > 0 &&
    diff.files.every(file => typeof file?.path === "string" && typeof file.changed === "boolean") &&
    (diff.targetDiff === undefined || (Array.isArray(diff.targetDiff) && diff.targetDiff.every(row => Number.isFinite(row?.delta))));
}

export function lastSet(set, noRuleSet = false) {
  if (set === null && noRuleSet === true) return "No rule set was used in this folder yet.";
  if (!set) return "AMC cannot identify a previous rule set.";
  const changes = set.changedSince.map(path => path.split(/[\\/]/).pop());
  return `Last rule set for ${set.agentId} — ${set.name} on ${time(set.at)}. ${changes.length ? `Different now — ${changes.join(", ")}.` : "The files checked match this set."}`;
}

export function limitRows(settings) {
  if (!settings) return [];
  const num = value => Number.isFinite(value) ? value.toLocaleString("en-GB", { maximumFractionDigits: 12 }) : "Not known";
  const names = { READ_ONLY: "Reading", WRITE_LOW: "Small changes", WRITE_HIGH: "Commands and bigger changes", DEPLOY: "Going live",
    NETWORK_EXTERNAL: "Messages to the outside", DATA_EXPORT: "Files sent out", SECURITY: "Security", FINANCIAL: "Money", IDENTITY: "Identity" };
  return [["Questions to an AI", num(settings.questionsPerDay), num(settings.questionsPerMinute)],
    ["Tokens", num(settings.tokensPerDay), num(settings.tokensPerMinute)],
    ["Dollars", settings.dollarsPerDay === null ? "Off. Needs a signed price list." : num(settings.dollarsPerDay), "None"],
    ...Object.entries(settings.actionsPerDay ?? {}).map(([key,n]) => [names[key] ?? key, num(n), "None"])];
}

export const integrity = status => ({ signed: "Signed", "not signed": "Cannot verify", missing: "Not set up" })[status] ?? "Not checked";

// A bound is necessary, never a promise that the next request fits its endpoint and size limits.
export function priceWarning(dollars, policy, now) {
  if (!(dollars > 0)) return "";
  const rule = "With this dollar limit, AMC answers only through AIs with a signed price for the request";
  const bounds = policy?.nativeUsdBounds ?? [];
  if (!policy || !Array.isArray(bounds) || !Number.isFinite(now)) return rule + ".";
  const key = b => JSON.stringify([b.providerId, b.model, b.encoderId, b.encoderVersion, b.endpoint]);
  const counts = new Map();
  for (const b of bounds) {
    if (!b?.expiresAt || !Number.isFinite(Date.parse(b.expiresAt))) return rule + ".";
    counts.set(key(b), (counts.get(key(b)) ?? 0) + 1);
  }
  const any = bounds.some(b => counts.get(key(b)) === 1 && Date.parse(b.expiresAt) > now);
  return rule + (any ? "." : ", and none has a usable price in these limits.");
}

export function aiStatus(list) {
  if (list?.state === "none") return "Every connected AI may be asked. A plan that is switched on limits this.";
  if (list?.state === "byHand") return "An operator wrote this list. Change it with amc residency init.";
  if (list?.state !== "ready") return "AMC could not check this list. Ask the operator to check the signed settings.";
  return [!list.ais.length && "No company or local program is allowed yet.", !list.canChange && "Only an owner can change this."].filter(Boolean).join(" ");
}

export function aiRequestText(waiting) {
  const { askedBy, ais, yes, needed, status, note } = waiting;
  const names = ais.map(nameAndAddress).join(", ");
  const answer = status === "DENIED" ? note || "Someone said no." : status === "EXPIRED" ? "Nobody answered in time."
    : `${yes} of ${needed} people said yes.`;
  return `${askedBy} asked to allow ${names}. ${answer}`;
}
