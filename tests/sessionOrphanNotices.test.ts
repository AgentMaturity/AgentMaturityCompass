import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleEvidenceRoute } from "../src/api/evidenceRouter.js";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { sessionAuditExport } from "../src/evidence/sessionAudit.js";
import { verifySessionExport } from "../src/observability/sessionExport.js";
import { extractSessionExportJson } from "../src/observability/sessionExportHtml.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { resumeSession } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { callRoute } from "./helpers/routeCall.js";

const identity = { agentId: "default", harnessVersion: "notices", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const claimant = { pid: process.pid, hostId: hostname(), bootId: "notice-test", startedAt: Date.now() };
const orphan = "unrelated-orphan";
const intact = "intact-notice-target";
let workspace: string;
let base: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-orphan-notices-")));
  workspace = join(base, "workspace");
  mkdirSync(workspace);
  vi.stubEnv("HOME", base);
  vi.stubEnv("AMC_HOME", join(base, "machine"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(base, "checkpoints"));
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-notice-test");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(base, { force: true, recursive: true });
});

function fixture(backend: "sqlite" | "jsonl"): void {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const store = openSessionEventStore(workspace, backend);
  const service = new SessionService(workspace, store);
  service.open({ sessionId: intact, ...identity });
  service.releaseWithoutClosing();
  appendOrphan(backend);
}

function appendOrphan(backend: "sqlite" | "jsonl"): void {
  const audit = openSessionEventStore(workspace, backend);
  try { audit.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: {} }); }
  finally { audit.close(); }
}

it.each(["sqlite", "jsonl"] as const)("reports the exact unrelated orphan when resuming on %s", backend => {
  fixture(backend);
  const resumed = resumeSession({ workspace, sessionId: intact, claimant, ...identity });
  try { expect(resumed.report).toMatchObject({ orphanSessions: { count: 1, sessionIds: [orphan] } }); }
  finally { resumed.service.releaseWithoutClosing(); }
});

it.each(["json", "html"] as const)("keeps the audit %s export and includes an unsigned workspace notice", async format => {
  fixture("sqlite");
  const result = sessionAuditExport(workspace, intact, format);
  expect(result.status).toBe(200);
  if (result.status !== 200) throw new Error(result.error);
  expect(result.workspaceWarning).toContain("Run amc session verify --orphans");
  if (format === "html") expect(result.body).toContain("1 session in this workspace failed its checks");
  const doc = format === "html" ? extractSessionExportJson(result.body).doc : JSON.parse(result.body) as unknown;
  expect(doc).toMatchObject({ workspaceNotice: { orphanSessionCount: 1, text: result.workspaceWarning } });
  expect(verifySessionExport(doc, { expectedFingerprint: sha256Hex(getPublicKeyPem(workspace, "monitor")) }).ok).toBe(true);
  const url = `/api/v1/evidence/sessions/${intact}/export?format=${format}`;
  const response = await callRoute(handleEvidenceRoute, workspace, "GET", url);
  expect(response.status).toBe(200);
  expect(response.headers["X-AMC-Workspace-Notice"]).toBe(result.workspaceWarning);
});

async function runCli(...flags: string[]) {
  const out: string[] = [], err: string[] = [];
  let exit = 0;
  const program = new Command().exitOverride();
  registerAgentCommands(program, { log: line => out.push(line), error: line => err.push(line), fail: () => { exit = 1; }, exit: code => { exit = code; } });
  const cwd = process.cwd();
  try {
    process.chdir(workspace);
    await program.parseAsync(["agent-loop", "run", "Prompt.", "--provider", "stub", "--tools", "none",
      "--credentials-home", join(base, "credentials"), "--keep-open", "--json", ...flags], { from: "user" });
    expect(exit, err.join("\n")).toBe(0);
    return { stdout: JSON.parse(out.at(-1)!), stderr: err.join("\n") };
  } finally { process.chdir(cwd); }
}

it("prints one resume notice on stderr and returns IDs in explicit --session JSON", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const { stdout: initial } = await runCli();
  appendOrphan("sqlite");
  const resumed = await runCli("--session", initial.sessionId);
  expect(resumed.stderr.match(/Run amc session verify --orphans/g)).toHaveLength(1);
  expect(resumed.stdout).toMatchObject({ sessionId: initial.sessionId, orphanSessions: { count: 1, sessionIds: [orphan] } });
});
