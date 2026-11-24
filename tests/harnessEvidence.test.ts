import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeNativeAgent } from "../src/agent/nativeAgentComposition.js";
import { renderVerifyReport, verifyAgentRun } from "../src/agent/runReport.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { EMPTY_TOOL_SEAM } from "../src/agent/toolSeam.js";
import { recordHarnessRecord } from "../src/harness/harnessEvidence.js";
import { harnessDigest } from "../src/harness/harnessRecord.js";
import { describeHarnessRows, harnessDigestsRecorded, harnessRowsOf } from "../src/harness/harnessRows.js";
import { openLedger } from "../src/ledger/ledger.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { agentPromptProfile } from "../src/prompt/agentPromptProfile.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspace } from "../src/workspace.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const state = vi.hoisted(() => ({ failRead: false }));
vi.mock("../src/harness/harnessWorkspace.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/harness/harnessWorkspace.js")>();
  return { ...actual, readWorkspaceHarness: (...args: Parameters<typeof actual.readWorkspaceHarness>) => {
    if (state.failRead) throw new TypeError("reader broke");
    return actual.readWorkspaceHarness(...args);
  } };
});

const SECRET = "sk-planted-route-secret-0042";
const dirs: string[] = [];
afterEach(() => { state.failRead = false; vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const route = { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, authorization: SECRET } };
function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-evidence-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-harness-evidence-home-")));
  dirs.push(dir, home);
  vi.stubEnv("AMC_HOME", home);
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  const session = new SessionService(dir);
  const registry = new AdapterRegistry();
  registry.register(stubProviderRoute());
  const profile = agentPromptProfile({ workspace: dir, agentId: "default", persona: `Persona text ${SECRET}.` });
  composeNativeAgent({ session, open: { agentId: "default", harnessVersion: "test", compositionDigest: "c".repeat(64), policyDigest: "p".repeat(64) },
    prompt: { profile }, route, tools: () => EMPTY_TOOL_SEAM,
    makeLlm: (bound: SessionService) => new LlmRuntime({ session: bound, registry, transport: stubProviderTransport(), credentials: {
      resolve: () => null, describe: () => ({ configured: false, source: null, writable: false }),
      set: async () => { throw new Error("fixture never writes credentials"); }, unset: async () => false } }) });
  return { dir, session };
}
const rows = (session: SessionService) => harnessRowsOf(session.readEvents());
/** The same composition again: the sources its provenance row recorded, as a resumed run would pass them. */
const again = (session: SessionService) => {
  const compose = session.readEvents().map(event => JSON.parse(event.meta_json)).find(meta => meta.auditType === "NATIVE_COMPOSITION_PROVENANCE" && meta.phase === "compose");
  recordHarnessRecord(session, { route, sources: compose.sources });
};

describe("harness record evidence (HP-35)", () => {
  it("writes one signed row at composition with the record, its digest and the run part; no prompt text or secret", async () => {
    const { dir, session } = fixture();
    const [row, ...rest] = rows(session);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ problem: null, harnessDigest: harnessDigest(row!.record!) });
    expect(row!.record!.run).toMatchObject({ model: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL }, loopSettings: "p".repeat(64), composition: "c".repeat(64) });
    const raw = session.readEvents().find(event => event.meta_json.includes("HARNESS_RECORD"))!;
    expect(raw.writer_sig).not.toBe("unsigned");
    expect(raw.meta_json).not.toContain(SECRET);
    expect(raw.meta_json).not.toContain("Persona text");
    const sessionId = session.sessionId;
    session.close({ reason: "completed" });
    const report = await verifyAgentRun(dir, sessionId);
    expect(report.integrityOk).toBe(true);
    expect(report.harnessDigests).toEqual([row!.harnessDigest]);
    expect(renderVerifyReport(report)).toContain(`harness record      ${row!.harnessDigest}`);
  });

  it("writes no second row while the harness is unchanged, and a new row when a hook or skill changed", () => {
    const { dir, session } = fixture();
    again(session);
    expect(rows(session)).toHaveLength(1);
    mkdirSync(join(dir, ".amc", "skills", "deploy"), { recursive: true });
    writeFileSync(join(dir, ".amc", "skills", "deploy", "SKILL.md"), "---\nname: deploy\ndescription: demo\n---\nbody\n");
    again(session);
    const [first, second] = rows(session);
    expect(second!.harnessDigest).not.toBe(first!.harnessDigest);
    expect(describeHarnessRows(session.readEvents()).at(-1)).toContain("The harness changed during this session.");
  });

  it("records a row saying the record could not be built, and the session goes on", () => {
    const { session } = fixture();
    state.failRead = true;
    writeFileSync(join(session.workspace, "AGENTS.md"), "changed\n");
    expect(() => again(session)).not.toThrow();
    expect(rows(session).at(-1)).toMatchObject({ harnessDigest: null, record: null, problem: "record-not-built:typeerror" });
    expect(harnessDigestsRecorded(session.readEvents()).at(-1)).toBe("unreadable (record-not-built:typeerror)");
  });

  it("is covered by the session chain: editing the row fails verification, and an edited record no longer matches its digest", async () => {
    const { dir, session } = fixture();
    const sessionId = session.sessionId;
    session.close({ reason: "completed" });
    const ledger = openLedger(dir);
    let edited = "";
    try {
      ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
      const stored = ledger.db.prepare("SELECT id, meta_json FROM evidence_events WHERE session_id = ? AND meta_json LIKE '%HARNESS_RECORD%'").get(sessionId) as { id: string; meta_json: string };
      const meta = JSON.parse(stored.meta_json);
      edited = JSON.stringify({ ...meta, record: { ...meta.record, workspace: { ...meta.record.workspace, sandbox: "unconfined" } } });
      ledger.db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?").run(edited, stored.id);
    } finally { ledger.close(); }
    expect((await verifyAgentRun(dir, sessionId)).integrityOk).toBe(false);
    expect(harnessRowsOf([{ event_type: "audit", meta_json: edited }])[0]!.problem).toBe("digest-mismatch");
  });

  it("reads a session from before harness records as having none", () => {
    expect(describeHarnessRows([{ event_type: "session/open", meta_json: "{}" }])).toEqual(["Harness record: none (this session started before harness records, or never composed)."]);
    expect(harnessDigestsRecorded([])).toEqual([]);
    expect(harnessRowsOf([{ event_type: "audit", meta_json: "{\"auditType\":\"HARNESS_RECORD\"" }])[0]!.problem).toBe("row-unreadable");
  });

  it("takes a row's problem only as a fixed code, and never returns a stored digest it did not recompute", () => {
    const row = (meta: object) => harnessRowsOf([{ event_type: "audit", meta_json: JSON.stringify({ auditType: "HARNESS_RECORD", ...meta }) }])[0]!;
    expect(row({ problem: "\u001b[2Jfree text" }).problem).toBe("row-unreadable");
    expect(row({ problem: "record-not-built:typeerror" }).problem).toBe("record-not-built:typeerror");
    const { session } = fixture();
    const meta = session.readEvents().map(event => JSON.parse(event.meta_json)).find(one => one.auditType === "HARNESS_RECORD");
    const forged = row({ ...meta, record: { ...meta.record, workspace: { ...meta.record.workspace, sandbox: "unconfined" } } });
    expect(forged).toMatchObject({ problem: "digest-mismatch", harnessDigest: null, record: null });
    expect(describeHarnessRows([{ event_type: "audit", meta_json: JSON.stringify({ auditType: "HARNESS_RECORD", problem: "x y" }) }])[0]).toContain("(row-unreadable)");
  });
});
