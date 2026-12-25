// Monitoring (HP-42): the canary of a new agent version and its state, shadow runs and their budget, the newest signed
// traffic drift report, and the post-market report over a period, built unsigned. Read-only: this page does not check
// the canary's stop conditions (a check that trips records a drift report and a hold), so it names the command that does.
import { fill, visible, agentFromUrl, agentPicker, bars, bootPage, card, commandLine, count, el, empty, note, pill, problem, readApi, short, steps, table, timeline, when, words } from "./hpKit.js";

const STATUS = { active: ["Running", "ok"], held: ["Held", "wait"], promoted: ["Promoted", "ok"], "rolled-back": ["Rolled back", "stop"] };
const SIGNALS = { guardDenialRate: "Guard refusals", toolFailureRate: "Tool failures", approvalRequestRate: "Approval requests", approvalRefusalRate: "Approval refusals",
  verificationFailureRate: "Failed checks", budgetStopRate: "Budget stops", turnErrorRate: "Turn errors", retryRate: "Retries" };
const signalName = (signal) => SIGNALS[signal] ?? String(signal).replace(/^toolShare:/, "Share of tool class ");
const CHANGES = { plan: "planned", hold: "held", promote: "promoted", rollback: "rolled back" };
const failed = (part) => (part && "error" in part ? note(`Could not be read: ${part.error}`, "status-bad") : null);

function canaryCard(agentId, canary) {
  const state = canary && "value" in canary ? canary.value : null;
  if (!state) {
    return card("Limited trial", failed(canary) ?? empty("No trial for this agent. With this command an owner gives a small part of the work to an approved new version. Afterwards this page shows how it does beside the old one, and when it stops.",
      `amc audit monitoring canary plan --agent ${agentId} --candidate <digest> --baseline <digest> --max-duration-hours <n> --session-token-file <owner token>`));
  }
  const { plan, status, change, automatic, actor, reason } = state.change;
  const [label, tone] = STATUS[status] ?? [words(status), "none"];
  const ended = status !== "active";
  return card("Limited trial",
    steps([{ label: "Planned", tone: "ok" }, { label: "Running", tone: "ok", hint: `${plan.percent}% of new sessions` },
      { label: ended ? label : "Promote or roll back", tone: ended ? tone : "none" }], { label: "Where the canary is" }),
    timeline([{ ts: plan.startAt, tone: "ok", label: "Start" }, { ts: state.ts, tone, label: `Last change: ${CHANGES[change] ?? change}` }, { ts: plan.endAt, tone: "none", label: "Window ends" }], { label: "Canary window" }),
    el("p", {}, pill(label, tone), ` Last change: ${CHANGES[change] ?? change}, by ${automatic ? "AMC automatically" : state.actorName ?? "an owner"} on ${when(state.ts)}.`),
    reason ? note(`Reason: ${visible(reason)}`, "") : null,
    table([["Candidate version", short(plan.candidateVersionDigest)], ["Baseline version", short(plan.baselineVersionDigest)], ["Candidate share", `${plan.percent}% of new sessions`],
      ["Most candidate sessions", plan.maxSessions ?? "no limit"], ["Window", `${when(plan.startAt)} to ${when(plan.endAt)}`],
      ["Stops when the candidate is worse by more than", plan.stopConditions.length ? plan.stopConditions.map((row) => `${signalName(row.signal)} ${row.maxIncrease}`).join(", ") : "no stop conditions"]]),
    commandLine("Stop conditions are checked when someone runs ", `amc audit monitoring canary status --agent ${agentId}`, "; a trip records a drift report and holds the canary."));
}

function shadowCard(canary, shadow) {
  const plan = canary && "value" in canary ? canary.value?.change.plan : null;
  if (!plan) return null;
  if (!plan.shadow.enabled) return card("Tests alongside live work", note("These tests are off for this canary."));
  const spend = shadow && "value" in shadow ? shadow.value : null;
  return card("Tests alongside live work", failed(shadow),
    spend ? bars([{ label: "Runs", tone: spend.runs >= plan.shadow.maxRuns ? "stop" : "ok", value: spend.runs, text: `${spend.runs} of ${plan.shadow.maxRuns}` },
      { label: "Tokens", tone: spend.tokens >= plan.shadow.maxTokens ? "stop" : "ok", value: spend.tokens / Math.max(1, plan.shadow.maxTokens) * plan.shadow.maxRuns,
        text: `${spend.tokens} of ${plan.shadow.maxTokens}` }], { label: "Shadow budget used", max: Math.max(1, plan.shadow.maxRuns) }) : null,
    spend?.unfinished ? note("A shadow run did not finish; it keeps its whole reservation.") : null);
}

function driftCard(drift) {
  const latest = drift && "value" in drift ? drift.value : null;
  if (!latest) return card("Traffic drift", failed(drift) ?? note("No traffic drift report has been recorded for this agent."));
  const report = latest.report;
  const signals = Array.isArray(report.signals) ? report.signals : [];
  const compared = signals.filter((row) => row.status === "compared");
  const tripped = new Set((report.tripped ?? []).map((row) => row.signal));
  return card("Traffic drift",
    compared.length ? bars(compared.map((row) => ({ label: signalName(row.signal), value: Math.abs(row.difference ?? 0), tone: tripped.has(row.signal) ? "stop" : (row.difference ?? 0) > 0 ? "wait" : "ok",
      text: `${row.difference > 0 ? "+" : ""}${row.difference}` })), { label: "Difference per signal, subject minus reference", max: Math.max(0.01, ...compared.map((row) => Math.abs(row.difference ?? 0))) }) : null,
    note(`Newest report, ${when(latest.ts)} (${report.mode === "canary" ? "canary candidate against baseline" : "a period against a reference period"}). Descriptive only: 95% intervals, not a test.`, ""),
    table(signals.map((row) => [signalName(row.signal), row.status === "compared" ? `${row.subject[0]}/${row.subject[1]} against ${row.reference[0]}/${row.reference[1]}` : "not enough data",
      row.status === "compared" ? `${row.difference} [${row.lower}, ${row.upper}]` : "", tripped.has(row.signal) ? pill("Tripped", "stop") : ""]), { head: ["Signal", "Counts", "Difference", "Stopped the canary"] }));
}

function postMarketCard(agentId) {
  const out = el("div", { "aria-live": "polite" });
  const day = (offset) => new Date(Date.now() + offset).toISOString().slice(0, 10);
  const form = el("form", { class: "row wrap", "aria-label": "Post-market report period" },
    el("label", {}, el("span", { class: "muted", text: "From" }), el("input", { type: "date", name: "since", value: day(-30 * 86_400_000), required: true })),
    el("label", {}, el("span", { class: "muted", text: "To (not included)" }), el("input", { type: "date", name: "until", value: day(86_400_000), required: true })),
    el("button", { type: "submit", text: "Build the report" }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    fill(out, note("Reading the verified evidence…"));
    try {
      const { report } = await readApi(`/api/v1/console/monitoring/agents/${encodeURIComponent(agentId)}/post-market?${new URLSearchParams({ since: form.elements.since.value, until: form.elements.until.value })}`);
      const denials = (report.denials ?? []).reduce((sum, row) => sum + row.count, 0);
      fill(out, 
        bars([{ label: "Sessions run", tone: "ink", value: report.sessions.ran }, { label: "Sessions verified", tone: "ok", value: report.sessions.verified },
          { label: "Approvals asked", tone: "ink", value: report.approvals.requested }, { label: "Approvals granted", tone: "ok", value: report.approvals.granted },
          { label: "Approvals refused", tone: "stop", value: report.approvals.refused }, { label: "Refusals by guards", tone: "wait", value: denials },
          { label: "Incidents", tone: "stop", value: report.incidents.total }, { label: "Kill switch uses", tone: "stop", value: report.killSwitches.total },
          { label: "Budget refusals", tone: "wait", value: report.budgetRefusals.total }], { label: "Post-market report totals" }),
        report.gaps.noData.total ? note(`${count(report.gaps.noData.total, "period")} with no verified data: the report cannot tell whether anything happened then.`) : null,
        report.gaps.unverified.total ? note(`${report.gaps.unverified.total} evidence entries could not be verified and are not counted.`, "status-bad") : null,
        el("ul", { class: "muted" }, (report.gaps.limitations ?? []).map((line) => el("li", { text: line }))),
        note("Unsigned: built for this page and saved nowhere."),
        commandLine("A signed copy with HTML: ", `amc audit monitoring report --agent ${agentId} --since ${form.elements.since.value} --until ${form.elements.until.value} --out report.json`));
    } catch (error) {
      fill(out, problem(error));
    }
  });
  return card("Post-market report", note("Counts only records AMC can verify. Pick a period of at most 366 days."), form, out);
}

void bootPage(async (app) => {
  const agentId = agentFromUrl();
  const data = await readApi(`/api/v1/console/monitoring/agents/${encodeURIComponent(agentId)}`);
  fill(app, agentPicker(agentId), canaryCard(agentId, data.canary), shadowCard(data.canary, data.shadow), driftCard(data.drift), postMarketCard(agentId));
});
