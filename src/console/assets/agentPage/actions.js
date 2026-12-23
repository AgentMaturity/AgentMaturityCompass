import { actionErrors } from "../actionErrors.js";
import { stillHere } from "../self/reads.js";
import { apiPost } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { manualIds } from "../agents/facts.js";
import { read, refresh } from "../home/read.js";
import { selected } from "./facts.js";

const reasons = ["It did something wrong", "I do not understand what it does", "This is a test"];

function question(api, lift) {
  const a = selected(api.state);
  if (lift ? !a.mayLift : !a.mayStop) return;
  api.set({ reviewedStop: JSON.stringify(a.freeze) });
  const title = lift ? `Let ${a.name} work again?` : `Stop ${a.name}?`;
  const words = lift ? "Write down what you found. AMC records your name and reason. This lifts the stops listed here, including stops from rules. Other stops can still apply."
    : "Only changes through AMC stop. Reading stays allowed. A running action may finish. The other agents go on. Press a reason to stop it now.";
  api.ask(title, words, html`${lift ? html`<ul>${a.stopIds.map(id =>
    html`<li>${a.freeze.incidents?.find(r => r.incidentId === id)?.reason || id}</li>`)}</ul>` :
    reasons.map(t => btn(t, { act: "stopNow", val: t }))}
    <form data-act="${lift ? "lift" : "stopReason"}" id="reasonForm">
      <label for="found">${lift ? "What did you find?" : "Or give your own reason"}</label>
      <input id="found" name="reason" required maxlength="500" autocomplete="off" aria-describedby="reasonHint">
      <p id="reasonHint" class="tiny">Enter a reason to continue. Keep private information out of the record.</p>
      <button class="btn" id="confirmStop" type="submit" disabled>${lift ? "Let it work again" : "Stop it"}</button>
    </form>${btn(lift ? "Keep it stopped" : "Let it go on", { act: "amc-shut", quiet: true })}`);
  const field = document.getElementById("found");
  field.oninput = () => { document.getElementById("confirmStop").disabled = !field.value.trim(); };
}

export function resultOfStop(lift, before, after, failed) {
  if (typeof after?.active !== "boolean" || !Array.isArray(after.incidentIds) || after.active !== !!after.incidentIds.length) return "AMC could not check the stop. Look again before trying again.";
  if (after.incidentIds?.includes("integrity")) return "AMC cannot check a stop record. This agent stays stopped.";
  if (after.active && manualIds(after).length) {
    if (lift) return "This agent is still stopped. Check the remaining stops.";
    return failed && manualIds(after).some(id => !before.includes(id)) ? "Stopped. Check who was recorded." : "Stopped.";
  }
  if (after.active) return "Another stop still applies.";
  if (lift) return "The stop is lifted.";
  return "AMC found no active stop. Check the agent again.";
}

export function failure(error) {
  if (error.status === 401) return "You are signed out. Sign in again.";
  if (error.status === 429) return "AMC is busy. Try again in a moment.";
  if (error.status === 403) {
    if (/signature invalid/.test(error.message)) return "AMC cannot check its list of people. Ask an owner.";
    if (/authority changed/.test(error.message)) return "Your rights changed. Sign in again.";
    if (/agent mode|terminal/.test(error.message)) return "Only a person at the terminal can lift this stop.";
    return "Your current sign-in cannot do this.";
  }
  if (/not registered/.test(error.message)) return "AMC does not control this agent yet.";
  if (/agent mode/.test(error.message)) return "An owner must change agent mode at the terminal.";
  if (Object.hasOwn(actionErrors, error.code)) return actionErrors[error.code];
  if (error.code === "FREEZE_REASON_REQUIRED") return "Give a short reason without private information.";
  if (!error.status) return "AMC did not answer. Check the result before trying again.";
  return "Something went wrong in AMC. Check the result before trying again.";
}

async function change(s, a, lift, reason) {
  const body = { agentId: s.id, reason };
  if (!lift) return apiPost("/api/v1/fleet/freeze", body);
  let status = (await read("freeze", s)).freeze;
  if (!status || JSON.stringify(status) !== s.reviewedStop) {
    throw new Error("changed");
  }
  // A manual lift may clear several stops. Check the current set again before each further press.
  for (const id of a.stopIds) {
    const left = manualIds(status);
    if (status.integrityProblems.length || status.incidentIds.some(key => !a.freeze.incidentIds.includes(key))) throw new Error("changed");
    if (!left.includes(id)) continue;
    await apiPost("/api/v1/fleet/freeze/lift", { ...body, incidentId: id });
    status = (await read("freeze", s)).freeze;
    if (!status) break;
  }
}

async function stop(api, lift, reason) {
  const s = api.state, a = selected(s);
  if (s.signedOut || s.writing || !reason.trim() || (lift ? !a.mayLift : !a.mayStop)) return;
  if (s.reviewedStop !== JSON.stringify(a.freeze)) {
    api.shut();
    return api.draw({ message: "It changed while you were reading. Open it again." });
  }
  api.set({ writing: true, ticket: null, reviewedStop: null });
  api.shut();
  api.draw({ message: lift ? "Checking the stops…" : "Stopping changes…" });
  let error;
  try {
    if (!await stillHere(api)) return;
    await change(s, a, lift, reason);
  } catch (e) { error = e; }
  const after = await read("freeze", s);
  const result = resultOfStop(lift, a.stopIds, after.freeze, !!error);
  const note = error?.message === "changed" ? "It changed while you were reading. Open it again." : error && failure(error);
  api.draw({ freeze: null, ...after, writing: false, message: [result, note].filter(Boolean).join(" "), now: Date.now(),
    ...(error?.status === 401 && { signedOut: true }) });
  await refresh(api, ["kill", "waiting", "projects", "inbox", "rules"]);
}

export const stopActs = {
  again() { location.reload(); },
  pause(_, __, api) { question(api, false); },
  restart(_, __, api) { question(api, true); },
  stopNow(value, _, api) { return stop(api, false, value); },
  stopReason(_, form, api) { return stop(api, false, form.elements.reason.value); },
  lift(_, form, api) { return stop(api, true, form.elements.reason.value); }
};
