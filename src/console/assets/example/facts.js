import { owner } from "../self/facts.js";

export function clinicOwner(me, host = globalThis.location?.hostname) {
  return Boolean(owner(me) && !me.isAdmin && !me.agentId && (!me.sessionAuthSource || me.sessionAuthSource === "LOCAL_USER")
    && (!host || ["localhost", "127.0.0.1", "[::1]"].includes(host)));
}

export function problemOf(error) {
  switch (error.code) {
    case "INPUT_INVALID": return "Give one reason in up to 500 characters. Leave out passwords and keys.";
    case "EXAMPLE_PRIVATE": return "Sign in on this computer as the owner who started this example.";
    case "EXAMPLE_MISSING": return "AMC could not find this example. Start again.";
    case "A4_PREVIEW_DISABLED": return "Examples are off. Ask the owner to turn them on.";
    case "EXAMPLE_CHANGED": return "The example changed. Open it again.";
    case "NOT_SEALED": return "This example has no sealed file. Open it again.";
    case "EXAMPLE_UNAVAILABLE": return "AMC could not finish the example. Check the example folder.";
    case "NAMES_COVERED": return "Names are covered now. Uncover them first.";
    default: return "AMC could not confirm the last step. Try again.";
  }
}

export function completeLetter(run) {
  return run?.state === "waiting" && run.before === null && typeof run.after === "string" && run.after.trim()
    && run.path && run.approvalRequestId && /^[a-f0-9]{64}$/.test(run.requestDigestSha256);
}
