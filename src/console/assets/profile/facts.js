import { providerLabel } from "../nativeTasksView.js";
import { account, owner, rolesOf, time } from "../self/facts.js";

export function identity(me) {
  const may = [];
  if (account(me) && me.roles?.some(role => ["APPROVER", "AUDITOR", "OWNER"].includes(role)))
    may.push(["say yes or no to requests your role covers", "./approvals"]);
  if (owner(me)) may.push(["set the rules for every agent", "./house-rules"],
    ["carry out a plan that others approved", "./fleet"], ["freeze one agent at a time", "./fleet"],
    ["invite people and take them out", "./users"]);
  const start = time(me.issuedTs), end = time(me.expiresTs);
  const hours = (me.expiresTs - me.issuedTs) / 3600000;
  return {
    name: me.username || "Unknown name", roles: rolesOf(me.roles), may,
    window: start && end ? `Since ${start}. Ends by itself on ${end}.` : "AMC cannot tell when this sign-in ends.",
    length: start && end && hours > 0 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : "Not known"
  };
}

export function configured(options) {
  if (!Array.isArray(options?.providers)) return null;
  const seen = new Map();
  for (const { id, plan, credential } of options.providers) {
    if (id === "chatgpt" && plan) seen.set(id, "ChatGPT plan");
    if (credential?.configured && credential.ref && id)
      seen.set(credential.ref, providerLabel(id).split(" · ")[0]);
  }
  return [...seen.values()];
}

export function note(about) {
  if (!Array.isArray(about?.lines) || about.damaged) return "AMC cannot read your saved lines now.";
  const count = about.lines.length;
  const status = about.allowed === false ? " These lines are off in this workspace." : about.on === false ? " You paused them." : "";
  return (count ? `${count} line${count === 1 ? "" : "s"} saved.` : "No saved lines yet.") + status;
}

export const chatUse = kinds => (kinds ?? []).map(kind => ({
  name: "your name", answers: "how you like answers", language: "your language", work: "your work", tools: "which AI to use"
})[kind]).filter(Boolean).join(", ");
