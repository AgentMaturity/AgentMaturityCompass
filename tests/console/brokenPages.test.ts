/**
 * Console pages a first-time user found broken or confusing in the view-only demo (2026-11-14 browser audit): Fleet
 * crashed on an undefined helper, Login offered a second sign-in to a signed-in user, Agent/Drift/Work Orders disagreed
 * about the same run, Outcomes called zero metrics "all satisfied", Assurance showed an ERROR run's number as a score,
 * Home and Approvals asked the A4 routes the demo session is always refused, and greyed-out controls never said why.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, test, vi } from "vitest";
import { roleGateNoteText } from "../../src/console/assets/api.js";
import { RUNS } from "../../src/console/assets/chat/surfaces/runs.js";
import { renderScoreGauge } from "../../src/console/assets/components/scoreGauge.js";
import { loginCardHtml } from "../../src/console/assets/loginView.js";
import { plainCodeHtml } from "../../src/console/assets/plainError.js";
import * as dailyView from "../../src/console/assets/dailyView.js";
import { emptyState, moreInfo } from "../../src/console/assets/pageKit.js";
import { awaitingEvidence, notYetScoredReason, confirmedAssessment } from "../../src/console/assets/firstScore.js";
import { liveRunCounts, liveRunEmptyHtml, liveRunNoteHtml, sessionsCountPath } from "../../src/console/assets/liveRunCounts.js";

const app = readFileSync("src/console/assets/app.js", "utf8");
const bodyOf = (source: string, signature: string): string => {
  const start = source.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
};
const escape = (text: unknown) => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

describe("Fleet", () => {
  test("the graph card's metric() helper is defined, escapes, and renders into the existing KPI grid", () => {
    const context = vm.createContext({ htmlEscape: escape });
    vm.runInContext(bodyOf(app, "function metric(label, value)"), context);
    const html = (context.metric as (label: string, value: unknown) => string)("Nodes", "<0>");
    expect(html).toContain('class="card studio-kpi"');
    expect(html).toContain("&lt;0&gt;");
    expect(bodyOf(app, "async function renderFleetLifecycle()")).toContain('<div class="studio-kpi-grid">');
    expect(app).not.toContain("metric-grid");
  });
});

describe("Login while signed in", () => {
  test("the login page asks who is signed in and shows them instead of the form", () => {
    const render = bodyOf(app, "async function renderPage()");
    expect(render).toMatch(/if \(page === "login"\) \{\s*const signedIn = await whoami\(\)\.catch\(\(\) => null\);\s*if \(signedIn\) renderSignedIn\(signedIn\);/);
    const signedIn = bodyOf(app, "function renderSignedIn(me)");
    expect(signedIn).toContain('" (view only)"');
    expect(signedIn).toContain('href="./home"');
    expect(signedIn).toContain('id="loginSignOutBtn"');
  });

  test("the demo note no longer sends a beginner to the emergency admin token", () => {
    const demo = loginCardHtml({ demoMode: true });
    const banner = demo.match(/<p class="banner">[\s\S]*?<\/p>/)?.[0] ?? "";
    expect(banner).toContain("Local demo mode");
    expect(banner).not.toMatch(/admin token/i);
  });
});

describe("one run state across Agent, Drift and Work Orders", () => {
  const context = vm.createContext({ htmlEscape: escape, plainCodeHtml });
  vm.runInContext([bodyOf(app, "function shortId(value"), bodyOf(app, "function formatTime(value)"),
    bodyOf(app, "const UNTRUSTED_SEAL_LABEL"), bodyOf(app, "function runStateSummary(agentId, latestRun)"), bodyOf(app, "function runStateWarning(latestRun)")].join("\n"), context);
  const summary = context.runStateSummary as (agentId: string, run: unknown) => string;
  const warning = context.runStateWarning as (run: unknown) => string;

  test("no run says so in plain words; an unusable run keeps its warning visible", () => {
    expect(summary("default", null)).toContain("No run yet for agent <strong>default</strong>");
    expect(warning(null)).toBe("");
    const invalid = { runId: "run-1", ts: 0, status: "INVALID", trustLabel: "UNRELIABLE — DO NOT USE FOR CLAIMS", claimEligible: false };
    expect(summary("default", invalid)).toContain('status <strong><span class="code-word" title="Code: INVALID">Does not check out</span></strong>');
    expect(summary("default", invalid)).toContain('claims <strong><span class="code-word" title="Code: BLOCKED">Blocked</span></strong>');
    expect(warning(invalid)).toContain("UNRELIABLE — DO NOT USE FOR CLAIMS");
    expect(warning(invalid)).toContain('class="status-bad"');
    expect(warning({ ...invalid, status: "VALID", trustLabel: "HIGH TRUST" })).toBe("");
  });

  test("Agent shows neither the file's own status nor its seal sentence when Studio's seal check fails", async () => {
    const root = { innerHTML: "", querySelector: () => null };
    let bars = 0;
    const report = { status: "VALID", integrityIndex: 0.99, trustLabel: "HIGH TRUST", evidenceCoverage: 0.9,
      layerScores: [{ avgFinalLevel: 3.25 }, { avgFinalLevel: 2.75 }],
      evidenceReadiness: { status: "READY", claimEligible: true, claimBoundary: "The artifact seal is valid, but no accepted evidence supports the score." } };
    const latestRun = { runId: "run-1", ts: 0, status: "VALID", trustLabel: "HIGH TRUST", claimEligible: true, sealVerified: false };
    const agent = vm.createContext({ ...dailyView, emptyState, moreInfo, awaitingEvidence, notYetScoredReason, confirmedAssessment, htmlEscape: escape, plainCodeHtml, root, currentAgent: () => "default", card: (t: string, b: string) => `<h3>${t}</h3>${b}`,
      apiGet: async (path: string) => path.endsWith("/status") ? { latestRun } : report, renderBars: () => { bars += 1; }, bindFullScore: () => {}, agentStrip: null, refreshUnifiedBanner: async () => {}, document: { getElementById: () => null } });
    vm.runInContext([bodyOf(app, "function apiPayload(envelope)"), bodyOf(app, "function shortId(value"), bodyOf(app, "function formatTime(value)"), bodyOf(app, "const UNTRUSTED_SEAL_LABEL"),
      bodyOf(app, "function runStateSummary(agentId, latestRun)"), bodyOf(app, "function runStateWarning(latestRun)"), bodyOf(app, "async function renderAgent()")].join("\n"), agent);
    await (agent.renderAgent as () => Promise<void>)();
    expect(root.innerHTML).toContain('Artifact status: <strong><span class="code-word" title="Code: INVALID">Does not check out</span></strong>');
    expect(root.innerHTML).not.toMatch(/seal is valid|HIGH TRUST|0\.990|ELIGIBLE|READY|90\.0%|3\.000|layerBars/);
    expect(root.innerHTML).toContain('Evidence Readiness: <strong><span class="code-word" title="Code: UNVERIFIED">Not verified</span></strong>');
    expect(bars).toBe(0);
  });

  test("all three pages use the shared sentence, and none dumps raw JSON as its body", () => {
    expect(bodyOf(app, "async function renderAgent()")).toContain("runStateSummary(agentId, row.latestRun)");
    expect(bodyOf(app, "async function renderWorkOrders()")).toContain("jsonDetails(runStateSummary(agentId, status.latestRun), status)");
    const drift = app.slice(app.indexOf('if (page === "drift")'), app.indexOf('if (page === "benchmarks")'));
    expect(drift).toContain("jsonDetails(runStateSummary(agentId, status.latestRun), status)");
    expect(drift).not.toContain("JSON.stringify(status");
    expect(app).not.toContain("No run found.");
    expect(app).toContain('if (page === "workorders") return await renderWorkOrders();');
  });

  test("Compare summarises the comparison and keeps the JSON collapsed", () => {
    const compare = bodyOf(app, "async function renderCompare()");
    expect(compare).toContain('<div id="cmpOut" aria-live="polite"></div>');
    expect(compare).toContain("jsonDetails(");
    expect(compare).not.toContain("out.textContent = displayJson");
  });
});

describe("Outcomes with nothing tracked", () => {
  test("says Nothing tracked yet instead of all satisfied, and collapses the raw objects", () => {
    const outcomes = bodyOf(app, "async function renderOutcomes()");
    expect(outcomes).toContain("Nothing tracked yet, so there is nothing to satisfy.");
    expect(outcomes).toMatch(/metricRows\.length === 0\s*\? "<p class='muted'>Nothing tracked yet, so there is nothing to satisfy\.<\/p>"/);
    expect(outcomes).not.toContain("JSON.stringify(report.categoryScores");
    expect(outcomes).toContain('card("Report Metadata", jsonDetails(');
  });
});

describe("Assurance", () => {
  test("a run detail distinguishes an ungraded check, a failed measurement and mismatched evidence", async () => {
    const { renderAssuranceRunPage } = await import("../../src/console/assets/assuranceRun.js");
    const root = { innerHTML: "" };
    const run = { runId: "selected", scope: { type: "AGENT", id: "demo" },
      score: { status: "INSUFFICIENT_EVIDENCE", pass: false, riskAssuranceScore: 0 } };
    const report = { agentId: "demo", assuranceRunId: run.runId };
    const render = () => renderAssuranceRunPage({ root, card: (title: string, html: string) => title + html,
      apiGet: async () => ({ run, report, findings: { findings: [] }, traceRefs: { refs: [] } }) });
    vi.stubGlobal("window", { location: { href: "http://localhost/assurance?runId=selected" } });
    try {
      await render();
      expect(root.innerHTML).toContain("Not evaluated");
      expect(root.innerHTML).not.toMatch(/>false<|No findings\.|0\.0\/100|Findings \(0\)/);
      run.score.status = "FAIL";
      await render();
      expect(root.innerHTML).toContain("0.0/100");
      expect(root.innerHTML).toContain("Did not pass");
      report.agentId = "other";
      await render();
      expect(root.innerHTML).toContain("could not verify");
      expect(root.innerHTML).not.toMatch(/0\.0\/100|Did not pass/);
    } finally { vi.unstubAllGlobals(); }
  });

  test("missing evidence cannot appear as a zero or enable a certificate for another report", async () => {
    const { renderAssurancePage } = await import("../../src/console/assets/assurance.js");
    const root = { innerHTML: "" };
    const run = { runId: "latest", scope: { type: "AGENT", id: "demo" }, status: "INSUFFICIENT_EVIDENCE", score: 0 };
    const detail = { run: { scope: run.scope, runId: run.runId, score: { status: run.status, riskAssuranceScore: 0 } },
      report: { agentId: "demo", assuranceRunId: run.runId } };
    const cert = { runId: run.runId, certId: "checked-certificate", status: "PASS" };
    const fixtures: Record<string, unknown> = {
      "/assurance/runs": { agentId: "demo", runs: [run] },
      "/assurance/runs/latest": detail, "/assurance/cert/latest": { latest: { cert, verify: { ok: true } } }
    };
    vi.stubGlobal("document", { getElementById: () => null });
    const render = () => renderAssurancePage({ root, card: (title: string, html: string) => title + html,
      apiGet: async (path: string) => fixtures[path.split("?")[0]!] ?? {} });
    try {
      await render();
      expect(root.innerHTML).toContain("Not evaluated");
      expect(root.innerHTML).not.toContain("0.0/100");
      expect(root.innerHTML).not.toContain("No findings for this run");
      expect(root.innerHTML).toMatch(/id="assuranceIssueCert"[^>]*disabled/);
      expect(root.innerHTML).not.toContain(cert.certId);
      run.status = detail.run.score.status = "FAIL";
      cert.status = "FAIL";
      await render();
      expect(root.innerHTML).toContain("0.0/100");
      expect(root.innerHTML).toContain(cert.certId);
      cert.runId = "another";
      await render();
      expect(root.innerHTML).not.toContain(cert.certId);
      detail.report.agentId = "another";
      await render();
      expect(root.innerHTML).toContain("could not verify");
      expect(root.innerHTML).not.toContain("0.0/100");
      expect(root.innerHTML).toMatch(/id="assuranceIssueCert"[^>]*disabled/);
    } finally { vi.unstubAllGlobals(); }
  });

  test("an ERROR run is shown as an error, never as a score", () => {
    const html = renderScoreGauge({ label: "Risk Assurance Score", score: 67.6, status: "ERROR" });
    expect(html).toContain("status-bad");
    expect(html).toContain("Error:");
    expect(html).not.toContain("67.6");
    expect(html).not.toContain("/100");
    expect(renderScoreGauge({ label: "Risk Assurance Score", score: 91, status: "PASS" })).toContain("91.0/100");
  });

  test("its write buttons are role-gated like the other write controls", () => {
    const assurance = readFileSync("src/console/assets/assurance.js", "utf8");
    // The test itself begins at the card above, which names who may press it.
    expect(readFileSync("src/console/assets/chat/surfaces/first.js", "utf8")).toContain('data-roles="${RUNS[step.run].who.join(",")}"');
    expect(RUNS.shield.who).toEqual(["OWNER", "OPERATOR"]);
    expect(assurance).toContain('id="assuranceIssueCert" class="secondary" data-roles="OWNER,OPERATOR"');
    expect(assurance).toContain('id="assuranceRequestWaiver" class="secondary" data-roles="OWNER"');
  });
});

describe("the view-only line", () => {
  test("the Mac demo points to the workspace command it can actually open", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 AMCStudio/1" });
    try {
      expect(roleGateNoteText({ userId: "local-demo", roles: ["VIEWER"] })).toMatch(/Studio.*Open My Workspace/);
    } finally { vi.unstubAllGlobals(); }
  });

  test("names amc up for the demo and the roles otherwise", () => {
    expect(roleGateNoteText({ userId: "local-demo", roles: ["VIEWER"] }))
      .toBe("View-only demo. To use this, start your own workspace: run amc up in a terminal.");
    expect(roleGateNoteText({ userId: "u1", roles: ["VIEWER", "AUDITOR"] }))
      .toBe("You are signed in as a viewer and an auditor. The grey buttons need someone with a different role.");
    expect(roleGateNoteText({ userId: "u2", roles: ["AUDITOR"] }))
      .toBe("You are signed in as an auditor. The grey buttons need someone with a different role.");
  });

  test("local demo can submit a constrained native task while an ordinary operator control stays disabled", () => {
    const source = readFileSync("src/console/assets/api.js", "utf8");
    const controls = ["nativeTaskSubmit", "promptBuildNow"].map(id => ({ id, disabled: false, dataset: { roles: "OPERATOR" } }));
    const scope = { querySelectorAll: () => controls };
    const state = { me: { userId: "local-demo", roles: ["VIEWER"] } };
    const gates = vm.runInNewContext("(" + bodyOf(source, "export function applyRoleGates(").replace("export ", "") + ")", { state });
    gates(scope);
    expect(controls.map(control => control.disabled)).toEqual([false, true]);
    state.me.userId = "viewer";
    gates(scope);
    expect(controls[0]!.disabled).toBe(true);
  });

  test("applyRoleGates inserts it once, outside #app, only when it disabled a control", () => {
    const gates = bodyOf(readFileSync("src/console/assets/api.js", "utf8"), "export function applyRoleGates(");
    expect(gates).toContain('if (gated === 0 || !app || doc.getElementById("roleGateNote")) return;');
    expect(gates).toContain("app.parentNode.insertBefore(note, app);");
    expect(gates).toContain("note.textContent = roleGateNoteText(state.me);");
  });
});

describe("requests a VIEWER or the demo session is always refused", () => {
  test("Home and Approvals skip the A4 routes for the demo session before asking", () => {
    const a4 = bodyOf(readFileSync("src/console/assets/a4.js", "utf8"), "async function showHomeEntry()");
    expect(a4.indexOf('who?.userId === "local-demo"')).toBeGreaterThan(-1);
    expect(a4.indexOf('who?.userId === "local-demo"')).toBeLessThan(a4.indexOf("previewOptions()"));
    const approvals = bodyOf(readFileSync("src/console/assets/a4Approvals.js", "utf8"), "export async function a4Projects()");
    expect(approvals.indexOf('"local-demo") return [];')).toBeGreaterThan(-1);
    expect(approvals.indexOf('"local-demo") return [];')).toBeLessThan(approvals.indexOf("apiNativeRequest(API)"));
  });

  test("Org pages never recompute on open; the button that does is for OWNER or OPERATOR (C-01)", () => {
    expect(bodyOf(app, "async function loadLatestOrgScorecard()")).not.toContain("/org/scorecards/recompute");
    const empty = bodyOf(app, "function noScorecardCard(title, again)");
    expect(empty).toContain('<button id="orgScoreBuild" data-roles="OWNER,OPERATOR">');
    expect(empty).toContain('apiPost("/org/scorecards/recompute"');
    expect(app).toContain('<button id="orgRunStartBtn" data-roles="OWNER,OPERATOR">Run</button>');
  });
});

describe("Live runs", () => {
  test("Create requires a name even when the latest run exists", async () => {
    const create = {};
    const stage = { value: "" };
    const name = { value: "  " };
    const controls = { runtimeCreateBtn: create, runtimeRunId: name, runtimeStage: stage };
    let click: (() => Promise<void>) | undefined;
    const requests: unknown[] = [];
    const latest = { runId: "finished-run", status: "completed", currentStage: "finished" };
    const context = vm.createContext({
      root: { innerHTML: "" },
      currentAgent: () => "agent-api",
      apiGet: async (path: string) => path.includes("/status?") ? { latest } : { runs: [latest] },
      apiPayload: (value: unknown) => value,
      apiPost: async (path: string, body: unknown) => requests.push({ path, body }),
      pageIntroHtml: () => "",
      statRowHtml: () => "",
      runCardsHtml: () => "",
      renderRuntimeEventRows: () => "",
      renderRuntimeRunRows: () => "",
      renderAgentSessionsInto: () => {},
      toolRatesHtml: () => "",
      liveRunCounts, liveRunEmptyHtml, liveRunNoteHtml, sessionsCountPath,
      plainCodeHtml: () => "",
      showResult: () => {},
      formatTime: () => "",
      htmlEscape: escape,
      moreInfo,
      document: { getElementById: (id: keyof typeof controls) => controls[id] },
      onAction: (control: unknown, _event: string, handler: () => Promise<void>) => {
        if (control === create) click = handler;
      }
    });
    vm.runInContext(bodyOf(app, "async function renderRuntimeRuns()"), context);
    await context.renderRuntimeRuns();
    expect(click).toBeDefined();
    await expect(click!()).rejects.toThrow("Enter a run name to create a run.");
    expect(requests).toEqual([]);

    name.value = " new-run ";
    await click!();
    expect(requests).toEqual([{
      path: "/api/v1/runtime/runs",
      body: { agentId: "agent-api", runId: "new-run", source: "studio", stage: "gateway.connected" }
    }]);
  });
});

describe("operator inbox", () => {
  const source = readFileSync("src/console/assets/operator.js", "utf8");
  const start = source.indexOf("const previewOff =");
  const context = vm.createContext({ list: (value: unknown) => (Array.isArray(value) ? value : []) });
  vm.runInContext(source.slice(start, source.indexOf("\n}\n", start) + 2).replace("export function", "function"), context);
  const strip = context.withoutDisabledPreview as (inbox: unknown) => { inbox: { items: Array<{ id: string }>; sources: Record<string, string> }; a4Off: boolean };

  test("a switched-off A4 preview is not a mandatory blocker", () => {
    const out = strip({
      items: [{ id: "source:a4", kind: "source_unavailable", nextAction: "The a4 source could not be read (A4_PREVIEW_DISABLED); nothing it holds is shown as clear." },
        { id: "waiver:1", kind: "waiver_expiring", nextAction: "renew" }],
      sources: { a4: "unavailable", assuranceWaivers: "ok" }
    });
    expect(out.a4Off).toBe(true);
    expect(out.inbox.items.map((item) => item.id)).toEqual(["waiver:1"]);
    expect(out.inbox.sources).toEqual({ assuranceWaivers: "ok" });
  });

  test("any other unreadable A4 source stays a blocker", () => {
    const inbox = { items: [{ id: "source:a4", nextAction: "The a4 source could not be read (A4_STORE_CORRUPT); nothing it holds is shown as clear." }], sources: { a4: "unavailable" } };
    const out = strip(inbox);
    expect(out.a4Off).toBe(false);
    expect(out.inbox).toBe(inbox);
  });
});

describe("labels and plain subtitles", () => {
  test("the audited controls carry a visible or aria label", () => {
    for (const fragment of ['<select id="firewallMode" aria-label=', '<select id="firewallDirection" aria-label=', '<input id="firewallAgent" aria-label=',
      '<textarea id="firewallText" rows="7" aria-label=', '<label for="budgetsDraft">', '<select id="orgNodeSelect" aria-label=',
      '<span class="muted">First node</span>\n        <select id="cmpA">', '<span class="muted">Second node</span>\n        <select id="cmpB">',
      '<span class="muted">Team or group</span>\n        <select id="orgCommitNode">', '<span class="muted">Plan kind</span>\n        <select id="orgCommitKind">',
      '<span class="muted">Length</span>\n        <select id="orgCommitDays">']) {
      expect(app, fragment).toContain(fragment);
    }
  });

  test("added UI text avoids certified, compliant and guarantee wording", () => {
    const added = [bodyOf(app, "function runStateWarning(latestRun)"), bodyOf(app, "async function renderWorkOrders()"),
      bodyOf(app, "function renderSignedIn(me)"), bodyOf(app, "async function renderOrgCommitments()")].join("\n");
    expect(added).not.toMatch(/certif|compliant|guarantee/i);
  });
});

describe("load failures and untrusted text (2026-11-14 source audit)", () => {
  test("Evidence counts sections that failed to load, Transparency does not call a failed request a failed check", () => {
    expect(app).toContain("const missed = (empty) => () => { missedSections += 1; return empty; };");
    expect(app).toMatch(/\$\{missedSections\} section\(s\) could not load/);
    expect(app).toContain('merkleVerify ? plainCodeHtml(merkleVerify.ok ? "PASS" : "FAILED") : "could not load');
  });

  test("the agent id from the URL and Ops server text are escaped; removing old records asks first", () => {
    const leases = app.slice(app.indexOf('if (page === "leases") {'));
    expect(leases).toContain("const agent = currentAgent()");
    expect(leases).toContain("Temporary access for ${htmlEscape(agent)}");
    expect(leases).toContain("Grant access to ${htmlEscape(agent)}");
    const ops = readFileSync("src/console/assets/ops.js", "utf8");
    expect(ops).not.toMatch(/\+ String\(error\) \+/);
    expect(ops).not.toMatch(/"<pre>" \+ JSON\.stringify/);
    // Changed on purpose (C-16, C-07): the browser confirm box became a second press on the button.
    expect(ops).toMatch(/action\("retention-run", "\/ops\/retention\/run", \{ dryRun: false \}, [^)]*\n\s*"remove old records \(this cannot be undone\)"\);/);
    expect(ops).toContain("if (confirmWhat && !confirmPress(event.currentTarget, confirmWhat)) return;");
  });
});

describe("Records wording", () => {
  test("cards, columns and buttons say record, not proof, and buttons start with a capital", () => {
    const assurance = readFileSync("src/console/assets/assurance.js", "utf8");
    expect(app).not.toMatch(/Enforce Resource Proof|Finding Proofs|<th>Proof<\/th>|>activate changes<|>rollback previous</);
    expect(assurance).not.toContain("<th>Proof</th>");
    expect(app).toContain('moreInfo("Enforce resource records"');
    expect(app).toContain(">Roll back to previous</button>");
  });
});

describe("Tools page on a phone", () => {
  test("the Allowed Tools table stacks each row as labelled lines below 480 px", () => {
    const css = readFileSync("src/console/assets/styles.css", "utf8");
    expect(app).toContain('<table class="stack-table">');
    for (const label of ["Tool", "Action class", "Exec ticket", "Identity"]) expect(app).toContain(`<td data-label="${label}">`);
    expect(css).toMatch(/@media \(max-width: 480px\) \{\s*\.stack-table thead \{ display: none; \}/);
    expect(css).toContain(".stack-table td::before { content: attr(data-label);");
  });
});

describe("drift results in Studio", () => {
  const run = { agentId: "health-a", triggered: false, ruleId: null, reasons: [] as string[], previousRunId: "one", currentRunId: "two", incidentId: null };

  test("show a limited comparison only for an evaluated pair from this agent", async () => {
    const { driftResult } = await import("../../src/console/assets/driftView.js");
    const clean = driftResult("health-a", { ...run, comparison: "COMPARED" });
    expect(clean).toContain("No drift rule fired");
    expect(clean).toContain("configured rules");
    for (const unreadable of [null, run, { ...run, agentId: "other" }, { ...run, previousRunId: "two" }, { ...run, reasons: undefined },
      { ...run, triggered: "false" }, { ...run, reasons: ["unknown outcome"] }, { ...run, reasons: ["alerts config invalid: missing"] },
      { ...run, reasons: ["INSUFFICIENT_EVIDENCE: report missing"] }]) {
      const text = driftResult("health-a", unreadable);
      expect(text).toContain("No comparison");
      expect(text).not.toContain("No drift rule fired");
    }
  });

  test("a stable comparison code decides guidance even after the reason text changes", async () => {
    const { driftResult } = await import("../../src/console/assets/driftView.js");
    const render = (comparison: string, reasons: string[] = []) => driftResult("health-a", { ...run, comparison, reasons });
    expect(render("HISTORY_REQUIRED", ["Get another score."])).toContain("Two full scores are needed");
    expect(render("RULES_UNAVAILABLE")).toContain("alert rules");
    expect(render("EVIDENCE_UNAVAILABLE")).toContain("AMC could not verify enough evidence");
    expect(render("COMPARED")).toContain("No drift rule fired");
    const paused = driftResult("health-a", { ...run, comparison: "COMPARED", activeFreeze: true });
    expect(paused).toContain("An execution pause is active");
    expect(paused).toContain("No drift rule fired");
    for (const value of ["TRIGGERED", "unrecognized", "EVIDENCE_UNAVAILABLE", "RULES_UNAVAILABLE"])
      expect(render(value)).not.toContain("No drift rule fired");
    for (const confirmation of ["unconfirmed", undefined]) {
      const out = driftResult("health-a", { ...run, comparison: "TRIGGERED", confirmation, ruleId: "sample",
        incidentId: "example", triggered: true, reasons: ["unavailable inputs"] });
      expect(out).toContain("unconfirmed");
    }
  });

  test("name the next step for empty history, uncertain results and alerts", async () => {
    const { driftResult } = await import("../../src/console/assets/driftView.js");
    const few = driftResult("health-a", { ...run, previousRunId: null, reasons: ["not enough runs for drift comparison"] });
    expect(few).toContain("Two full scores are needed");
    expect(few).toContain('href="./agent?agent=health-a"');
    const held = driftResult("health-a", { ...run, previousRunId: null, reasons: ["not enough runs for drift comparison"] }, "/w/lab/console/drift");
    expect(held).toContain("from a terminal in the workspace folder");
    expect(held).not.toContain("Run the full score");
    const flagged = driftResult("health-a", { ...run, ruleId: "<risk>", triggered: true, incidentId: "event-a", reasons: [
      "unconfirmed: comparison needs more history", "overall drop 3 >= 1"] });
    expect(flagged).toContain("A drift rule fired");
    expect(flagged).toContain("unconfirmed");
    expect(flagged).toContain("event-a");
    expect(flagged).toContain("overall drop 3");
    expect(flagged).not.toContain("<risk>");
    const excluded = driftResult("health-a", { ...run, reasons: ["UNVERIFIED: other agent excluded from drift"] });
    expect(excluded).toContain("excluded");
    expect(excluded).not.toContain("No drift rule fired");
  });
});
