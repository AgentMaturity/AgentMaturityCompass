import { learnStopper } from "./coverRule.js";
import { clock, day } from "./dates.js";
import { liveSlot } from "./parts/liveSlot.js";
import { fill, html } from "./html.js";
import { ico } from "./icons.js";

// Only verified facts supply names. These strings go through html`…` or htmlEscape.
const unknown = "AMC could not check whether everything is stopped.";
const unknownAgent = "AMC could not check whether this agent is stopped.";
const when = ts => {
  return new Date(ts).toDateString() === new Date().toDateString() ? `at ${clock(ts)}` : `on ${day(ts, { year: false })} at ${clock(ts)}`;
};
const notice = (what, person, ts, reason) => {
  if (person) learnStopper(person); // while names are covered, the message names nobody
  return `${what}. ${person ? `${person} did this` : "This happened"} ${when(ts)}. Reason: ${reason}`;
};

export function stopText(status) {
  if (!Array.isArray(status?.kills)) return unknown;
  if (status.active === false && status.unverifiable === 0 && !status.kills.length) return "";
  // A record that AMC cannot read never hides the stops it can read.
  const said = status.kills.map(kill => {
    if (!kill?.signature || kill.signature === "unsigned" || !kill.scope?.id || !kill.issuedBy ||
        !Number.isFinite(kill.issuedTs) || typeof kill.reason !== "string" ||
        !["stop_all", "stop_new_effects"].includes(kill.mode)) return unknown;
    const all = kill.mode === "stop_all";
    const { kind, id } = kill.scope;
    const what = {
      workspace: all ? "Everything that AMC controls is stopped" : "Everything that changes something is stopped",
      agent: all ? `Agent ${id} is stopped` : `Everything that ${id} changes is stopped`,
      tool_class: `Every action of the kind ${id} is stopped`,
      provider: all ? `Questions to ${id} are stopped` : `A stop for ${id} is set, but questions to it still go out`
    }[kind];
    return typeof what === "string" ? notice(what, kill.issuedBy, kill.issuedTs, kill.reason) : unknown;
  });
  if (status.active !== true || status.unverifiable !== 0 || !said.length) said.push(unknown);
  return [...new Set(said)].join(" ");
}

export function freezeText(status) {
  if (!Array.isArray(status?.incidents) || !Array.isArray(status.incidentIds)) return unknownAgent;
  // Reading stays allowed. A person stops every change, a rule only the kinds of change it names.
  const said = status.incidents.map(row => notice(`${row.frozenBy ? "Everything that" : "Some of what"} ${status.agentId} changes is stopped`,
    row.frozenBy, row.createdTs, row.reason));
  if (status.incidentIds.some(id => ["integrity", "kill-switch:unreadable", "kill-switch:unverifiable"].includes(id))) said.push(unknownAgent);
  return said.join(" ");
}

const changes = ["KILL_SWITCH_ACTIVATED", "KILL_SWITCH_RELEASED", "FREEZE_APPLIED", "FREEZE_LIFTED", "INCIDENT_CREATED", "INCIDENT_UPDATED"];

/** `url` is the address of the event stream, or a function that takes the handler where the page has a stream already. */
export function observeStops(read, url, draw, agentId) {
  let current, disconnect;
  const doc = globalThis.document;
  const check = async () => {
    current?.abort();
    const request = new AbortController();
    current = request;
    const timeout = setTimeout(() => request.abort(), 10_000);
    let signedOut = false;
    const get = path => read(path, { signal: request.signal }).then(result => result?.data)
      .catch(error => { signedOut ||= error?.status === 401; return null; });
    try {
      const [status, agent] = await Promise.all([get("/api/v1/runtime/kill-switch"),
        agentId && get("/api/v1/fleet/freeze/status?agentId=" + encodeURIComponent(agentId))]);
      if (current !== request) return;
      const all = stopText(status), one = agentId ? freezeText(agent) : "";
      // "You are signed out" stands on the page already. A stop belongs to people who are signed in.
      draw(signedOut ? "" : all === unknown && one === unknownAgent ? unknown : [all, one].filter(Boolean).join(" "));
    } finally { clearTimeout(timeout); }
  };
  const requests = ["APPROVAL_REQUEST_CREATED", "APPROVAL_DECISION_RECORDED", "APPROVAL_QUORUM_MET",
    "APPROVAL_DENIED", "APPROVAL_CANCELLED", "APPROVAL_EXPIRED", "APPROVAL_CONSUMED", "AUDIT_EVIDENCE_REQUEST_UPDATED",
    "ADVISORY_CREATED", "ADVISORY_ACKNOWLEDGED", "CHAT_WAITS"];
  if (["approvals", "memory"].includes(doc?.body?.dataset?.page)) requests.push(...changes);
  const refresh = () => { if (current) window.dispatchEvent(new Event("amc-requests-changed")); };
  const connect = () => {
    const stream = new EventSource(url, { withCredentials: true });
    for (const name of changes) stream.addEventListener(name, () => { if (current && !doc?.hidden) void check(); });
    for (const type of ["USERS_CHANGED", "HOUSE_RULES_CHANGED", "SKILLS_CHANGED", "HOOKS_CHANGED"]) {
      stream.addEventListener(type, () => {
        if (current) window.dispatchEvent(new CustomEvent("amc-house-changed", { detail: { type } }));
      });
    }
    // Both the badge and the decision pages use the same stream. No request data leaves this listener.
    for (const name of requests) stream.addEventListener(name, refresh);
    return stream;
  };
  const pause = () => {
    disconnect?.();
    disconnect = null;
    current?.abort();
    current = null;
  };
  const sync = () => {
    if (doc?.hidden) return pause();
    void check();
    if (typeof url !== "function") disconnect ??= liveSlot(connect, () => {});
  };
  if (typeof url === "function") url(event => {
    if (current && changes.includes(event.type)) void check();
    if (requests.includes(event.type)) refresh();
  });
  doc?.addEventListener?.("visibilitychange", sync);
  sync();
  const timer = setInterval(() => { if (!doc?.hidden) void check(); }, 30_000);
  return () => {
    doc?.removeEventListener?.("visibilitychange", sync);
    clearInterval(timer);
    pause();
  };
}

/** The message above the page. It says nothing until the first answer is there, and says so when no answer comes. */
export function startStopBand(main, apiGet, withBase, subscribe) {
  const band = document.createElement("div");
  band.setAttribute("role", "status");
  band.className = "stop-band";
  band.hidden = true;
  let last;
  const draw = text => {
    if (text === last) return; // the same answer twice keeps the focus, and a screen reader stays silent
    last = text;
    const cut = text.indexOf(". ") + 1 || text.length;
    band.hidden = !text;
    band.classList.toggle("unsure", text.startsWith(unknown) || text.startsWith(unknownAgent));
    fill(band, html`${ico("stopped", 24)}<span><strong>${text.slice(0, cut)}</strong>${text.slice(cut)}</span>
      <a class="btn sm" href="./stop-all">See what is stopped</a>`);
  };
  main.prepend(band);
  const query = new URLSearchParams(location.search);
  const start = () => observeStops(apiGet, subscribe ?? withBase("/events/org"), draw, query.get("agentId") || query.get("agent") || "default");
  let leave = start();
  window.addEventListener("amc-session-ended", () => { leave(); band.remove(); }, { once: true });
  window.addEventListener("pagehide", () => { leave(); band.hidden = true; last = undefined; });
  window.addEventListener("pageshow", event => { if (event.persisted && band.isConnected) leave = start(); });
}
