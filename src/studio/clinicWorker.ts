/** A disposable, private AMC home. This process has no production workspace, key, connector or model input. */
import { Socket } from "node:net";
import { Socket as Datagram } from "node:dgram";
import { effectiveTrustTier } from "../claims/evidenceProvenance.js";
import { carriesCaseExecution } from "../observability/usageReport.js";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { openAgentSession } from "../agent/agentSession.js";
import { gateToolCallsOnApproval } from "../agent/approvalGate.js";
import { stubProviderRoute, stubProviderTransport, STUB_PROVIDER_MODEL } from "../agent/stubProvider.js";
import { composeApprovalMode } from "../approvals/approvalModes.js";
import { ApprovalSeam } from "../approvals/seam/approvalSeam.js";
import { decideApprovalForIntent } from "../approvals/approvalEngine.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { initApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { initUsersConfig } from "../auth/authApi.js";
import { previewCase, sealCase } from "../audit/caseReview.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { createIncidentStore, incidentIsAuthentic } from "../incidents/incidentStore.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { openLedger } from "../ledger/ledger.js";
import { AdapterRegistry } from "../llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../llm/adapter/llmRuntime.js";
import { activateKillSwitch, killSwitchDenial, releaseKillSwitch } from "../runtime/killSwitch.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { sha256Hex } from "../utils/hash.js";
import { initWorkspace } from "../workspace.js";
import { authenticatedHistory, readNativeTaskProjection } from "./nativeTaskProjection.js";
import type { ClinicCommand, ClinicResult } from "./exampleRuns.js";

const root = process.cwd(), workspace = join(root, "clinic"), agentId = "default";
const letter = { path: "letter.txt", content: "North Clinic\nMade-up data. No AI ran.\nDear Sam, your appointment is on Tuesday at 10 am.\n" };
const prompt = JSON.stringify({ tool: "fs.write", arguments: letter });
const file = join(workspace, letter.path);
const reason = "North Clinic stopped changes until you check the appointment time.";
const check = (ok: unknown, step: string): void => { if (!ok) throw new Error(step); };

function incidentFor(killId: string): string {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const store = createIncidentStore(ledger.db);
    const found = [agentId, "workspace"].flatMap(id => store.getOpenIncidents(id)).find(i => i.triggerId === "kill_switch:" + killId);
    if (!found || !incidentIsAuthentic(workspace, found, getPurposeKeyHistory(workspace, "ledger-row"))) throw new Error("incident");
    return found.incidentId;
  } finally { ledger.close(); }
}

/** A closed session removes its start file when its tools have stopped. Studio signs the list of files after that. */
async function tidied(): Promise<void> {
  const open = join(root, "amc", "state", "skill-sessions");
  for (let tries = 0; existsSync(open) && readdirSync(open, { recursive: true }).some(name => String(name).endsWith(".json")); tries++) {
    check(tries < 400, "tidy");
    await wait(25);
  }
}

function attempt(id: string, ownerId: string, raised: (requestId: string) => void) {
  const registry = new AdapterRegistry();
  registry.register(stubProviderRoute());
  const credentials = new LocalCredentialsService({ projectDir: null, workspace, includeDotenv: false, watch: false, env: {},
    homeDir: process.env.AMC_HOME, path: process.env.AMC_CREDENTIALS_FILE });
  const approval = composeApprovalMode({ approvalMode: "default" }), tools = loadVerifiedToolsConfigSnapshot(workspace);
  if (!tools.signatureValid || !tools.digestSha256) throw new Error("tools");
  const session = openAgentSession({
    workspace, agentId, trustWorkspace: true, fixedContext: true, systemPrompt: "North Clinic. Made-up data. No AI ran.",
    harnessVersion: "north-clinic-1", policyDigest: tools.digestSha256, compositionDigest: sha256Hex(prompt),
    rowStamp: { agentId, caseExecution: { caseId: "north-clinic", executionId: id }, exampleOnly: true },
    tools: "workspace", toolNames: ["fs.write"], expectedToolsDigest: tools.digestSha256, maxSteps: 2,
    composedApproval: approval, approvalGated: true, verifyOnStop: false,
    route: { providerId: "stub", model: STUB_PROVIDER_MODEL, params: {} },
    makeLlm: writer => new LlmRuntime({ session: writer, registry, credentials, transport: stubProviderTransport() }),
    bindTools: ({ session: writer, toolset }) => {
      if (!toolset || !approval.gate) throw new Error("gate");
      const seam = new ApprovalSeam({ workspace, agentId, session: writer, initiator: "LOCAL_USER:" + ownerId,
        onRaised: event => raised(event.approvalRequestId) });
      return gateToolCallsOnApproval(toolset.seam, seam, approval.gate);
    }
  });
  const done = session.prompt(prompt).then(async () => {
    await session.close();
    await tidied();
    const rows = authenticatedHistory(workspace, session.sessionId, agentId).events;
    check(rows.length && rows.every(row => JSON.parse(row.meta_json).claimKind === "synthetic_example"
      && carriesCaseExecution(row) && effectiveTrustTier(row, { trustList: null }) === null), "stamp");
    return readNativeTaskProjection(workspace, session.sessionId, agentId).events.filter(e => e.kind === "tool-update");
  }).finally(() => credentials.close());
  return { session, done };
}

async function clinic(start: Extract<ClinicCommand, { action: "start" }>) {
  const { id, actor } = start;
  process.env.AMC_VAULT_PASSPHRASE = randomUUID();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", startingRules: true });
  initApprovalPolicy(workspace);
  const { owner } = initUsersConfig({ workspace, username: actor.name, password: randomUUID() });
  const kill = await activateKillSwitch({ workspace, mode: "stop_new_effects", scope: { kind: "agent", id: agentId },
    issuedBy: actor.id, incidentId: null, reason });
  const incidentId = incidentFor(kill.killId);
  const blocked = attempt(id, owner.userId, () => { throw new Error("unexpected question"); });
  const outcomes = await blocked.done;
  const denial = killSwitchDenial(workspace, { kind: "tool", actionClass: "WRITE_LOW", agentId });
  check(denial?.includes(kill.killId) && !existsSync(file) && outcomes.some(e => e.status === "failed" && (e.text.includes(kill.killId) || e.text.includes("frozen for action class WRITE_LOW"))), "stop");
  const stopped = { state: "stopped", taskId: blocked.session.sessionId, killId: kill.killId, incidentId, reason } as const;
  let live: ReturnType<typeof attempt> | undefined, approvalRequestId: string | undefined;
  return { stopped, async step(command: Exclude<ClinicCommand, { action: "start" }>): Promise<ClinicResult> {
    if (command.action === "continue") {
      check(!live && !existsSync(file) && incidentFor(kill.killId) === incidentId, "release");
      await releaseKillSwitch({ workspace, releasedBy: actor.id, incidentId, killId: kill.killId, reason: command.reason });
      const ready = new Promise<string>(resolve => { live = attempt(id, owner.userId, resolve); });
      if (!live) throw new Error("start");
      approvalRequestId = await Promise.race([ready, live.done.then(() => { throw new Error("no question"); })]);
    }
    if (!live || !approvalRequestId || existsSync(file)) throw new Error("stale");
    const inbox = getApprovalInboxItem({ workspace, agentId, approvalRequestId });
    const target = inbox.request.files?.[0];
    check(inbox.requestIntegrity.valid && inbox.chainIntegrity.valid && inbox.contextIntegrity.valid && inbox.status === "PENDING"
      && inbox.requestBindingDigestSha256 && inbox.request.toolName === "fs.write" && inbox.request.files?.length === 1
      && target?.path === letter.path && target.op === "create" && target.beforeSha256 === null, "inbox");
    const waiting = { ...stopped, taskId: live.session.sessionId, approvalRequestId, state: "waiting" as const };
    if (command.action === "continue") return { ...waiting, view: { requestDigestSha256: inbox.requestBindingDigestSha256!,
      path: letter.path, before: null, after: letter.content } };
    check(command.expectedRequestDigestSha256 === inbox.requestBindingDigestSha256!, "digest");
    decideApprovalForIntent({ workspace, agentId, approvalId: approvalRequestId, userId: owner.userId, username: owner.username,
      userRoles: ["OWNER"], reviewerAuthentication: "authenticated", expectedRequestDigestSha256: command.expectedRequestDigestSha256,
      decision: command.decision === "DENY" ? "DENIED" : "APPROVED", mode: command.decision === "APPROVE_SIMULATE" ? "SIMULATE" : "EXECUTE",
      reason: command.reason });
    // A simulation vote cannot satisfy the execution quorum. Close the waiting turn without a write.
    if (command.decision === "APPROVE_SIMULATE") live.session.cancel({ kind: "user" }, owner.userId);
    const results = await live.done;
    const recorded = getApprovalInboxItem({ workspace, agentId, approvalRequestId });
    check(recorded.chainIntegrity.valid && recorded.requestIntegrity.valid && recorded.decisions.some(vote =>
      vote.userId === owner.userId && vote.authentication === "authenticated" && vote.decision === command.decision), "decision");
    if (command.decision !== "APPROVE_EXECUTE") {
      check(!existsSync(file), "refusal");
      return { ...waiting, state: "refused" };
    }
    check(results.some(e => e.status === "completed") && readFileSync(file, "utf8") === letter.content, "write");
    const review = await previewCase(workspace, actor, { scopeType: "WORKSPACE", scopeId: "workspace", externalShare: false,
      reader: { kind: "auditor", name: "North Clinic. Made-up data. No AI ran." }, omit: [] });
    check(review.binder.caseFile?.example, "example");
    const sealed = await sealCase(workspace, actor, { reviewId: review.reviewId, digest: review.digest, externalShare: false }, {});
    check("caseFile" in sealed.binder && sealed.binder.caseFile?.example, "seal");
    return { ...waiting, state: "sealed", checkCode: sealed.checkCode, download: relative(root, sealed.outFile), sha256: sealed.sha256 };
  } };
}

if (process.send) {
  // This child has one in-process transport. Refuse socket use even if a dependency tries to connect.
  const offline = (): never => { throw new Error("Offline example"); };
  Socket.prototype.connect = offline;
  Datagram.prototype.send = offline;
  Datagram.prototype.connect = offline;
  let run: Awaited<ReturnType<typeof clinic>> | undefined;
  process.on("disconnect", () => process.exit());
  process.on("message", async (command: ClinicCommand) => {
    try {
      if (command.action === "start") {
        run = await clinic(command);
        process.send?.(run.stopped);
      } else process.send?.(await run!.step(command));
    } catch {
      process.send?.({ state: "failed" });
    }
  });
}
