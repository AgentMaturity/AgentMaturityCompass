import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { listProjectedSpans, projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { loadProjectMetric, sampleProjectMetric, saveProjectMetric, saveProjectMonitor, type MetricDefinition } from "../../src/observability/projectTraceMetrics.js";
import { checkProjectMonitor, projectMonitorHistory } from "../../src/observability/projectTraceMonitor.js";

describe("scoped metric windows and the signed local monitor", () => {
  let workspace: string;
  let endpoint: string;
  let server: Server;
  const trace = "33333333333333333333333333333333";
  const agentId = "metrics-test";
  const scope = (projectId: string) => ({projectId, agentId});
  const metric = (projectId: string, windowMs: number): MetricDefinition => ({
    ...scope(projectId), schema: "amc.project-trace-metric/v1", operation: "error_rate", traffic: "unclassified",
    groupBy: "kind", name: "Observed error rate", minimum: 1, windowMs
  });
  const enroll = (projectId: string, errorCategories = false) => issueLeaseForCli({workspace, agentId, ttl: "10m", scopes: "hook:observe",
    routes: "/hooks/otlp/v1/traces," + projectionLeaseRoute(projectId, undefined, false, errorCategories), models: "*", tpm: 1, rpm: 50}).token;
  const span = (n: number, code: number, kind: string) => ({traceId: trace, spanId: n.toString(16).padStart(16, "0"),
    status: {code}, attributes: [{key: "openinference.span.kind", value: {stringValue: kind}}],
    startTimeUnixNano: "1000000", endTimeUnixNano: "1000000"});
  const send = async (token: string, spans: ReturnType<typeof span>[]) => {
    const res = await fetch(endpoint, {method: "POST", headers: {"content-type": "application/json", "x-amc-lease": token},
      body: JSON.stringify({resourceSpans: [{scopeSpans: [{spans}]}]})});
    expect(res.status).toBe(200);
  };
  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), "amc-trace-metric-"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "trace-metric-test-vault");
    initWorkspace({workspacePath: workspace, trustBoundaryMode: "isolated"});
    ensureLeaseRevocationStore(workspace);
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      void handleOtlpHttp({workspace, req, res, url, pathname: url.pathname});
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    endpoint = "http://127.0.0.1:" + (server.address() as {port: number}).port + "/v1/traces";
  });
  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(workspace, {recursive: true, force: true});
    vi.unstubAllEnvs();
  });

  it("pins the definition and distinguishes empty, unknown, measured zero, scope and conflicting span revisions", async () => {
    const project = "window";
    const token = enroll(project);
    const spec = metric(project, 60_000);
    const revision = saveProjectMetric(workspace, spec);
    expect(saveProjectMetric(workspace, {...spec, minimum: 3})).not.toBe(revision);
    expect(loadProjectMetric(workspace, scope(project), revision).minimum).toBe(1);
    expect(() => loadProjectMetric(workspace, scope("foreign"), revision)).toThrow();
    const empty = sampleProjectMetric(workspace, spec, Date.now());
    expect(empty.overall).toMatchObject({status: "empty", value: null});
    await send(token, [span(1, 1, "TOOL"), span(2, 0, "LLM")]);
    await send(enroll("foreign"), [span(1, 2, "TOOL")]);
    let result = sampleProjectMetric(workspace, spec, Date.now() + 1);
    expect(result.overall).toEqual({group: "all", status: "measured", value: 0, measured: 1, spanCount: 2, unknown: 1});
    expect(result.groups.find(c => c.group === "LLM")).toMatchObject({status: "insufficient", value: null, unknown: 1});
    expect(sampleProjectMetric(workspace, {...spec, operation: "mean_duration_ms"}, Date.now() + 1).overall.value).toBe(0);
    await send(token, [span(3, 2, "TOOL"), span(4, 2, "TOOL")]);
    result = sampleProjectMetric(workspace, spec, Date.now() + 1);
    expect(result.overall.value).toBe(2 / 3);
    expect(result.issues[0]).toMatchObject({kind: "TOOL", count: 2, traceCount: 1});
    expect(result.issues[0]!.examples.every(e => result.evidence.some(s => s.eventId === e.eventId))).toBe(true);
    await send(token, [span(3, 1, "TOOL")]);
    expect(sampleProjectMetric(workspace, spec, Date.now() + 1)).toMatchObject({conflicts: 1, overall: {status: "incomplete", value: null}});
  });

  it("separates declared causes for similar failures, suppresses arbitrary text, and preserves legacy fingerprints", async () => {
    const project = "issue-categories";
    const granted = enroll(project, true), legacy = enroll(project);
    const fixture = (id: number, code: number, ...categories: string[]) => {
      const item = span(id, code, "TOOL");
      for (const category of categories) item.attributes.push({key:"amc.error.category", value:{stringValue:category}});
      return item;
    };
    const timedOut = fixture(1, 2, "timeout");
    await send(granted, [timedOut, fixture(2, 2, "throttled"), fixture(3, 2, "private-message-123"),
      fixture(4, 2, "timeout", "unavailable"), fixture(5, 1, "timeout")]);
    await send(granted, [timedOut]);
    await send(legacy, [fixture(6, 2, "timeout")]);
    const listed = listProjectedSpans(workspace, scope(project)).spans;
    expect(listed).toHaveLength(6);
    expect(listed.filter(s => s.errorCause).map(s=>s.errorCause!.category).sort()).toEqual(["throttled","timeout"]);
    expect(JSON.stringify(listed)).not.toContain("private-message-123");
    const result = sampleProjectMetric(workspace, metric(project, 60000), Date.now()+1);
    expect(result.issues.map(i=>[i.errorCause?.category??"unclassified",i.count]).sort()).toEqual([["throttled",1],["timeout",1],["unclassified",3]]);
    expect(new Set(result.issues.map(i=>i.fingerprint)).size).toBe(3);
    for(const issue of result.issues) for(const e of issue.examples) expect(listed.find(s=>s.eventId===e.eventId)?.errorCause).toEqual(issue.errorCause);
  });

  it("deduplicates concurrent breach checks and restart, holds an incident open without data, and records a measured recovery", async () => {
    const project = "monitor";
    const token = enroll(project);
    const spec = metric(project, 1);
    const metricId = saveProjectMetric(workspace, spec);
    const monitorId = saveProjectMonitor(workspace, {...scope(project), schema: "amc.project-trace-monitor/v1", name: "Failures",
      metricId, threshold: 0.5, direction: "above", owner: "operator", delayMs: 0, breachWindows: 1, recoveryWindows: 1});
    const arrival = (id: string) => listProjectedSpans(workspace, scope(project)).spans.find(s => s.spanId === id)!.receivedMs;
    await send(token, [span(1, 2, "TOOL")]);
    const breachEnd = arrival("0000000000000001") + 1;
    const checks = await Promise.all([1, 2].map(() => checkProjectMonitor(workspace, scope(project), monitorId, breachEnd)));
    expect(checks.filter(c => c.recorded)).toHaveLength(1);
    expect(checks[0]!.record).toMatchObject({transition: "breach", state: "open", window: {overall: {value: 1}}});
    const hold = await checkProjectMonitor(workspace, scope(project), monitorId, breachEnd + 1);
    expect(hold.record).toMatchObject({state: "open", transition: null, window: {overall: {status: "empty"}}});
    await send(token, [span(2, 1, "TOOL")]);
    const cleared = await checkProjectMonitor(workspace, scope(project), monitorId, arrival("0000000000000002") + 1);
    expect(cleared.record).toMatchObject({transition: "recovery", state: "normal", window: {overall: {value: 0}}});
    expect(projectMonitorHistory(workspace, scope(project), monitorId).map(r => r.transition)).toEqual(["breach", null, "recovery"]);
    expect((await checkProjectMonitor(workspace, scope(project), monitorId, breachEnd)).recorded).toBe(false);
    await expect(checkProjectMonitor(workspace, scope(project), monitorId, Date.now() + 60_000)).rejects.toThrow(/delay/);
  });
  it("returns scoped cited research, exact coverage gaps and budget or cancellation outcomes without broader reads", async () => {
    const {runProjectTraceResearch} = await import("../../src/observability/projectTraceResearch.js");
    const {initUsersConfig,addUser,createSession} = await import("../../src/auth/authApi.js");
    const {prepareOnlineJob,advanceOnlineJob} = await import("../../src/eval/onlineProjectionEval.js");
    const project = "research";
    const token = enroll(project);
    await send(token,[span(1,2,"TOOL"),span(2,1,"LLM")]);
    await send(enroll("outside-research"),[span(3,2,"AGENT")]);
    const q = {...scope(project),job:"triage" as const,fromMs:Date.now()-60_000,untilMs:Date.now()+1,maxReceipts:2,traffic:"unclassified" as const};
    const result = await runProjectTraceResearch(workspace,q);
    expect(result).toMatchObject({state:"complete",examined:2,externalCostUsd:0,findings:[{kind:"TOOL",errorObservations:1,citations:[{projectId:project}]}]});
    const coverage = await runProjectTraceResearch(workspace,{...q,job:"coverage",expectedKinds:["AGENT","TOOL"]});
    expect(coverage.findings).toMatchObject([{kind:"AGENT",state:"absent_in_window",count:0},{kind:"TOOL",state:"observed",count:1}]);
    expect(await runProjectTraceResearch(workspace,{...q,maxReceipts:1})).toMatchObject({state:"budget_exhausted",findings:[]});
    const ctrl = new AbortController();
    const running = runProjectTraceResearch(workspace,q,{signal:ctrl.signal}); ctrl.abort();
    expect(await running).toMatchObject({state:"cancelled",findings:[]});
    initUsersConfig({workspace,username:"research-owner",password:"research-owner-password"});
    const researchOperator=addUser({workspace,username:"research-operator",password:"research-operator-password",roles:["OPERATOR"]});
    const tokenBytes=createSession({workspace,user:researchOperator}).token;
    const {changeProjectTraceGrant}=await import("../../src/watch/projectTraceGrants.js");
    await changeProjectTraceGrant(workspace,{action:"issue",subjectUserId:researchOperator.userId,...scope(project),expiresMs:Date.now()+86400000},()=>"fixture-owner");
    const session = join(workspace,"research-session.token");
    writeFileSync(session,tokenBytes,{mode:0o600});
    const job = await prepareOnlineJob(workspace,session,{schema:"amc.online-evaluation/v1",runKey:"research-health",mode:"window",
      query:{...scope(project),fromMs:0,untilMs:2},evaluator:{metric:"span-success"},seed:"fixed",samplePermille:1000,cap:10,trafficClass:"unclassified"});
    await advanceOnlineJob(workspace,session,job.id,"run");
    const health = await runProjectTraceResearch(workspace,{...q,job:"evaluator-health",onlineJobId:job.id},{sessionTokenFile:session});
    expect(health.findings).toMatchObject([{jobId:job.id,scored:2,windowOutcomes:2}]);
    await expect(runProjectTraceResearch(workspace,{...q,projectId:"outside-research",job:"evaluator-health",onlineJobId:job.id},{sessionTokenFile:session})).rejects.toThrow(/scope/);
  });

});
