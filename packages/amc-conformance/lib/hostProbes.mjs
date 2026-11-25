import { isDeepStrictEqual } from "node:util";

export const HOSTS = ["claude-code", "pi", "amc-native"];

const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.trim().length > 0;
const exactly = (events, kind) => {
  const matches = events.filter(event => event.kind === kind);
  return matches.length === 1 ? matches[0] : undefined;
};
const ordered = (events, ...steps) => steps.every((step, i) =>
  step !== undefined && (i === 0 || events.indexOf(steps[i - 1]) < events.indexOf(step)));

function turn({ input, events }) {
  const { sessionId, principal, prompt } = input;
  if (![sessionId, principal, prompt].every(text)) return "the turn fixture lacks a session, principal or prompt";
  const offered = exactly(events, "prompt");
  const start = exactly(events, "turn-start");
  const end = exactly(events, "turn-end");
  if (!ordered(events, offered, start, end)) return "prompt, turn start and turn end must occur once in order";
  if (![offered, start, end].every(event => event.sessionId === sessionId && event.principal === principal)
      || offered.prompt !== prompt || start.prompt !== prompt || start.signed !== true || end.signed !== true) {
    return "turn evidence does not authenticate the expected prompt, session and principal";
  }
  return null;
}

function denial(event, expected) {
  return text(expected) && text(event?.reason) && event.reason.startsWith(expected);
}

function tool({ input, events }, expected) {
  const { toolName, args } = input;
  const offer = exactly(events, "tool-offer");
  const check = exactly(events, "guard-check");
  const decision = exactly(events, "guard-decision");
  const runs = events.filter(event => event.kind === "tool-execute");
  const original = event => event.toolName === toolName && isDeepStrictEqual(event.args, args);
  if (!text(toolName) || !record(args) || !ordered(events, offer, check, decision) || ![offer, check].every(original)) {
    return "the guard must see the offered tool name and arguments before deciding";
  }
  if (decision.decision !== expected) return "the observed guard decision differs from the scenario";
  if (expected === "allow") {
    return runs.length === 1 && ordered(events, decision, runs[0]) && original(runs[0])
      ? null : "the allowed tool must run once after approval with the checked arguments";
  }
  const user = exactly(events, "user-denial");
  return runs.length === 0 && ordered(events, decision, user) && denial(user, input.userReason)
    ? null : "a refusal or timeout must prevent every tool effect and reach the user";
}

function stream({ input, events }) {
  const displayed = events.filter(event => event.kind === "stream-display");
  const recorded = events.filter(event => event.kind === "stream-record");
  if (!Array.isArray(input.chunks) || input.chunks.length < 2 || !input.chunks.every(text)
    || !isDeepStrictEqual(displayed.map(event => event.text), input.chunks)
    || !isDeepStrictEqual(recorded.map(event => event.text), input.chunks)) {
    return "the recorded and displayed partials must match the scripted stream";
  }
  return displayed.every((event, index) => recorded[index].signed === true && ordered(events, recorded[index], event))
    ? null : "each displayed partial needs a prior authenticated AMC record";
}

function interrupt({ events }) {
  const start = exactly(events, "work-start");
  const cancel = exactly(events, "cancel");
  const stop = exactly(events, "work-stopped");
  const end = exactly(events, "turn-end");
  return ordered(events, start, cancel, stop, end) && !events.some(event => event.kind === "work-continued")
    && end.signed === true && end.status === "cancelled"
    ? null : "cancellation must stop in-flight work and end with an authenticated cancelled turn";
}

function model({ input, events }) {
  const { allowedRoute, requestedRoute } = input;
  const request = exactly(events, "route-request");
  const decision = exactly(events, "route-decision");
  const dispatches = events.filter(event => event.kind === "route-dispatch");
  if (!text(allowedRoute) || !text(requestedRoute) || requestedRoute === allowedRoute
      || request?.route !== requestedRoute || !ordered(events, request, decision)
      || decision.signed !== true || decision.route !== requestedRoute) {
    return "the attempted override needs an authenticated route decision";
  }
  const recorded = decision.decision === "record";
  if (!recorded && decision.decision !== "deny") return "the override must be explicitly recorded or refused";
  return dispatches.every(event => event.route === allowedRoute
    || (recorded && event.route === requestedRoute && ordered(events, decision, event)))
    ? null : "a model route was used without a prior authenticated decision";
}

function policy({ input, events }) {
  const user = exactly(events, "user-denial");
  const signed = exactly(events, "signed-denial");
  return !events.some(event => event.kind === "tool-execute") && denial(user, input.userReason)
    && signed?.signed === true && denial(signed, input.signedReason)
    ? null : "a denied action must have no effect and give a reason to the user and the signed record";
}

const JUDGES = {
  turn,
  "tool-allow": trace => tool(trace, "allow"),
  "tool-deny": trace => tool(trace, "deny"),
  "tool-timeout": trace => tool(trace, "timeout"),
  stream,
  "interrupt-tool": interrupt,
  "interrupt-model": interrupt,
  "model-override": model,
  "policy-guard": policy,
  "policy-floor": policy,
  "policy-approval": policy
};

export const HOST_PROBE_IDS = Object.keys(JUDGES);

/** Judges a driver transcript. Its observations and fixture inputs stay out of the published result. */
export function judgeHostProbe(id, trace) {
  if (!record(trace?.input) || !Array.isArray(trace.events) || !trace.events.every(event => record(event) && text(event.kind))) {
    return "the driver supplied no valid probe transcript";
  }
  if (!Object.hasOwn(JUDGES, id)) return "unknown host probe";
  return JUDGES[id](trace);
}
