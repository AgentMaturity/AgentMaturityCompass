import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPrivateKeyPem, getPublicKeyPem, signHexDigest } from "../../src/crypto/keys.js";
import { registerSessionExportCommands } from "../../src/cli-session-export-commands.js";
import { exportSessionBundle, verifySessionExport as verifyBundleExport } from "../../src/evidence/sessionExport.js";
import { buildSessionExport, verifySessionExport } from "../../src/observability/sessionExport.js";
import { extractSessionExportJson, renderSessionExportHtml } from "../../src/observability/sessionExportHtml.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import * as liveSeals from "../../src/session/liveSessionSealVerification.js";
import { signTrustList } from "../../src/trust/index.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { plainSummary } from "../../packages/verifier/src/cli.js";
import { verifyArtifact } from "../../packages/verifier/src/index.js";
import { exitCode } from "../../packages/verifier/src/report.js";
import { listEntry, testKey, trustList } from "../trust/trustFixtures.js";

const verifyBundle = (bundle: unknown, fp: string) => verifyBundleExport({ bundle, expectedMonitorFingerprint: fp }).ok;

/** UX-05: the standalone verifier reads `amc session export` output offline, and fails closed on tampering and unknown versions. */
describe("amc-verify reads a session export", () => {
  let workspace: string;
  const root = testKey();
  const asOf = new Date();
  beforeEach(() => {
    for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-verifier-session-export");
    workspace = mkdtempSync(join(tmpdir(), "amc-verify-session-"));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  });
  afterEach(() => { lockVault(workspace); vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });

  function session(close: boolean): string {
    const s = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
    s.open({ sessionId: "audit-session", agentId: "default", harnessVersion: "verifier-test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    s.startTurn({ trigger: "user" }); s.startStep();
    s.recordToolCall({ toolCallId: "call-1", toolName: "fs.write", args: '{"path":"hello.txt"}', dispatch: "native", parentToken: null });
    s.recordToolResult({ toolCallId: "call-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "wrote hello.txt" });
    s.endStep({ stopReason: "end_turn", usage: null }); s.endTurn({ reason: "complete" }); s.sealTurn();
    if (close) s.close({ reason: "completed" });
    s.disposeWithoutClosing();
    return "audit-session";
  }

  function trust(purposes: string[] = ["ledger-row"]) {
    const asOf = new Date(); // after the rows were written: a fixed earlier instant would read them as from the future
    const monitor = getPublicKeyPem(workspace, "monitor");
    const entry = { ...listEntry({ publicKeyPem: monitor, privateKeyPem: "", keyId: sha256Hex(monitor) }), purposes,
      validFrom: new Date(asOf.getTime() - 86_400_000).toISOString(), validTo: null } as Parameters<typeof trustList>[0][number];
    const list = trustList([entry], { issuedAt: new Date(asOf.getTime() - 3_600_000).toISOString(), expiresAt: new Date(asOf.getTime() + 86_400_000).toISOString() });
    return { trustLists: [JSON.parse(JSON.stringify(signTrustList(list, root.privateKeyPem)))], trustRoots: [root.keyId], asOf };
  }
  const bytes = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2));

  it("verifies a sealed bundle's signatures, chain, seal and summary", () => {
    const bundle = exportSessionBundle({ workspace, sessionId: session(true) });
    const report = verifyArtifact(bytes(bundle), trust());
    expect(report.artifact.kind).toBe("session-export");
    expect(report.integrity.status).toBe("pass");
    expect(report.issuerAdmission.status).toBe("pass");
    expect(report.completeness.status).toBe("pass");
    expect(exitCode(report), "complete and sealed").toBe(4);
    expect(plainSummary(report)).toContain("unchanged, and every signature checks out");
    expect(plainSummary(report)).toContain("whether what it says is true was not checked");
  });

  it("reports legacy nonempty seals as weaker than identity-bound seals in both export formats", () => {
    const sessionId = session(true);
    const bundle = exportSessionBundle({ workspace, sessionId });
    const doc = buildSessionExport({ workspace, sessionId, includeContent: false });
    const trustOptions = trust();
    const tail = bundle.rows.at(-1)!.event_hash;
    const key = getPrivateKeyPem(workspace, "ledger-row");
    const legacySeal = signHexDigest(tail, key);
    const boundSeal = (id: string) =>
      `amc.session-seal/v2:${signHexDigest(sha256Hex(JSON.stringify(["amc.session-seal", 2, id, tail])), key)}`;
    const cases = [
      ["identity-bound", boundSeal(sessionId), true],
      ["legacy", legacySeal, true],
      ["different identity", boundSeal("other-session"), false],
      ["legacy signature tagged as v2", `amc.session-seal/v2:${legacySeal}`, false],
      ["unknown seal version", boundSeal(sessionId).replace("/v2:", "/v3:"), false],
    ] as const;
    const legacyWarning = "legacy seal: not bound to its session; equal to a row signature";
    for (const [label, signature, expected] of cases) {
      const sealedBundle = { ...bundle, record: { ...bundle.record, session_seal_sig: signature } };
      const sealedDoc = { ...doc, record: { ...doc.record!, session_seal_sig: signature } };
      const html = renderSessionExportHtml(sealedDoc);
      const embedded = extractSessionExportJson(html);
      const legacy = label === "legacy";
      const expectedStatus = legacy ? "not-evaluated" : expected ? "pass" : "fail";
      expect(embedded.error, label).toBeNull();
      const exportVerdicts = [verifyBundleExport({ bundle: sealedBundle, expectedMonitorFingerprint: doc.monitorKeyFingerprint }),
        verifySessionExport(sealedDoc, { expectedFingerprint: doc.monitorKeyFingerprint }),
        verifySessionExport(embedded.doc, { expectedFingerprint: doc.monitorKeyFingerprint })];
      for (const verdict of exportVerdicts) {
        expect(verdict.ok, label).toBe(expected && !legacy);
        if (legacy) expect(verdict).toMatchObject({ integrity: "legacy-seal", errors: [], warnings: [legacyWarning] });
      }
      for (const artifact of [bytes(sealedBundle), bytes(sealedDoc), Buffer.from(html)]) {
        const checked = verifyArtifact(artifact, trustOptions);
        expect(checked.integrity.status, label).toBe(expectedStatus);
        if (legacy) {
          expect(checked).toMatchObject({ trusted: false, issuerAdmission: { status: "pass" } });
          expect(checked.warnings).toContain(legacyWarning);
          expect(plainSummary(checked)).toContain(legacyWarning);
          expect(exitCode(checked)).toBe(3);
          expect(verifyArtifact(artifact, { ...trustOptions, expectScope: { subject: "other-agent" } }).scope.status).toBe("fail");
        }
      }
    }
  });

  it("requires successful live seal admission before exporting either format", () => {
    const sessionId = session(true);
    const bundle = exportSessionBundle({ workspace, sessionId });
    const doc = buildSessionExport({ workspace, sessionId, includeContent: false });
    const sealCheck = vi.spyOn(liveSeals, "verifyLiveSessionSeal").mockReturnValue(false);
    try {
      expect(() => exportSessionBundle({ workspace, sessionId })).toThrow("seal signature invalid");
      expect(() => buildSessionExport({ workspace, sessionId, includeContent: false })).toThrow("seal signature invalid");
      expect(verifyBundle(bundle, doc.monitorKeyFingerprint)).toBe(true);
      expect(verifySessionExport(doc, { expectedFingerprint: doc.monitorKeyFingerprint }).ok).toBe(true);
      const sessionStore = { workspace, backend: "sqlite" as const };
      expect(verifyBundleExport({ bundle, expectedMonitorFingerprint: doc.monitorKeyFingerprint, sessionStore }).ok).toBe(false);
      expect(verifySessionExport(doc, { expectedFingerprint: doc.monitorKeyFingerprint, sessionStore }).ok).toBe(false);
    } finally { sealCheck.mockRestore(); }
  });

  it("requires a viewer's lifecycle record to name the exported session", () => {
    const doc = buildSessionExport({ workspace, sessionId: session(true), includeContent: false });
    const unrelatedRecord = { ...doc, record: { ...doc.record!, session_id: "other-session" } };
    expect(verifySessionExport(unrelatedRecord, { expectedFingerprint: doc.monitorKeyFingerprint }).ok).toBe(false);
    expect(verifyArtifact(bytes(unrelatedRecord), trust()).integrity.status).toBe("fail");
  });

  it("prints the legacy seal limitation and exits 3 in AMC verify-export", async () => {
    const sessionId = session(true);
    const bundle = exportSessionBundle({ workspace, sessionId });
    const doc = buildSessionExport({ workspace, sessionId, includeContent: false });
    const signature = signHexDigest(bundle.rows.at(-1)!.event_hash, getPrivateKeyPem(workspace, "ledger-row"));
    const paths = [join(workspace, "legacy-bundle.json"), join(workspace, "legacy-viewer.html")];
    writeFileSync(paths[0]!, JSON.stringify({ ...bundle, record: { ...bundle.record, session_seal_sig: signature } }));
    writeFileSync(paths[1]!, renderSessionExportHtml({ ...doc, record: { ...doc.record!, session_seal_sig: signature } }));
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    try {
      for (const path of paths) {
        for (const json of [false, true]) {
          output.mockClear();
          const program = new Command();
          registerSessionExportCommands(program.command("session"));
          await expect(program.parseAsync(["session", "verify-export", path, "--expect-monitor", doc.monitorKeyFingerprint,
            ...(json ? ["--json"] : [])], { from: "user" })).rejects.toThrow("exit 3");
          const text = output.mock.calls.map(args => args.join(" ")).join("\n");
          const warning = "legacy seal: not bound to its session; equal to a row signature";
          if (json) expect(JSON.parse(text)).toMatchObject({ ok: false, integrity: "legacy-seal", warnings: [warning],
            report: { integrity: { status: "not-evaluated" }, trusted: false } });
          else { expect(text).toContain("Session export integrity INCOMPLETE"); expect(text).toContain(warning); }
        }
      }
    } finally { exit.mockRestore(); output.mockRestore(); }
  });

  it("reports the optional checkpoint check as unavailable for a valid portable v2 bundle", async () => {
    const bundle = exportSessionBundle({ workspace, sessionId: session(true) });
    const path = join(workspace, "portable-v2.json");
    writeFileSync(path, JSON.stringify(bundle));
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    try {
      const program = new Command();
      registerSessionExportCommands(program.command("session"));
      await expect(program.parseAsync(["session", "verify-export", path, "--expect-monitor", bundle.descriptor.monitorKeyFingerprint,
        "--require-seal-check", "--json"], { from: "user" })).rejects.toThrow("exit 3");
      expect(JSON.parse(String(output.mock.lastCall?.[0]))).toMatchObject({ ok: false, status: "seal-check-unavailable", legacySeals: 0,
        sealDowngradeChecked: false, report: { integrity: { status: "not-evaluated" }, trusted: false } });
    } finally { exit.mockRestore(); output.mockRestore(); }
  });

  it("reads a session left open by /exit and says it is not sealed", () => {
    const doc = buildSessionExport({ workspace, sessionId: session(false), includeContent: true, decryptContent: true });
    const report = verifyArtifact(bytes(doc), trust());
    expect(report.integrity.status).toBe("pass");
    expect(report.completeness.status).toBe("not-evaluated");
    expect(report.completeness.reasons.join(" ")).toContain("may be a cut-off copy");
    expect(exitCode(report), "not sealed").toBe(3);
  });

  it("fails an unsealed export with a row taken out of the middle (the chain shows it)", () => {
    const doc = buildSessionExport({ workspace, sessionId: session(false), includeContent: false });
    const report = verifyArtifact(bytes({ ...doc, rows: doc.rows.filter((_, index) => index !== 2) }), trust());
    expect(report.integrity.status).toBe("fail");
    expect(report.integrity.errors.join(" ")).toContain("chain is broken");
  });

  it("reads the HTML viewer's embedded document and says the page around it was not checked", () => {
    const doc = buildSessionExport({ workspace, sessionId: session(true), includeContent: true, decryptContent: true });
    const report = verifyArtifact(Buffer.from(renderSessionExportHtml(doc)), trust());
    expect(report.integrity.status).toBe("pass");
    expect(report.completeness.status).toBe("not-evaluated");
    expect(report.completeness.reasons.join(" ")).toContain("the readable page was not checked against the record");
    expect(plainSummary(report)).toContain("Not a pass");
  });

  it("accepts the workspace notice as unsigned context and refuses an unexpected message", () => {
    const doc = buildSessionExport({ workspace, sessionId: session(true), includeContent: false });
    const workspaceNotice = { orphanSessionCount: 1, text: "1 session in this workspace failed its checks. Run amc session verify --orphans to list them." };
    const report = verifyArtifact(bytes({ ...doc, workspaceNotice }), trust());
    expect(report.integrity.status).toBe("pass");
    expect(report.warnings).toContainEqual(expect.stringContaining("the workspace notice is unsigned context"));
    const malformed = { ...doc, workspaceNotice: { ...workspaceNotice, text: "The workspace passed." } };
    expect(verifyArtifact(bytes(malformed), trust()).integrity.status).toBe("fail");
    expect(verifySessionExport(malformed, { expectedFingerprint: doc.monitorKeyFingerprint }).ok).toBe(false);
  });

  it("fails a changed row, a removed row and a changed shown text", () => {
    const sessionId = session(true);
    const bundle = exportSessionBundle({ workspace, sessionId });
    const edited = structuredClone(bundle);
    const callRow = edited.rows.find(row => row.event_type === "tool/call")!;
    expect(callRow.meta_json).toContain("fs.write");
    callRow.meta_json = callRow.meta_json.replace("fs.write", "fs.read");
    expect(verifyArtifact(bytes(edited), trust()).integrity.status).toBe("fail");
    const dropped = structuredClone(bundle);
    dropped.rows.splice(3, 1);
    const report = verifyArtifact(bytes(dropped), trust());
    expect(report.integrity.status).toBe("fail");
    expect(report.reasonCodes.integrity).toContain("DIGEST_MISMATCH");
    const doc = buildSessionExport({ workspace, sessionId, includeContent: true, decryptContent: true });
    const call = doc.rows.find(row => row.event_type === "tool/result")!;
    const shown = { ...doc, content: { ...doc.content, [call.id]: { ...(doc.content![call.id] as object), text: "wrote nothing" } } };
    expect(verifyArtifact(bytes(shown), trust()).integrity.status).toBe("fail");
  });

  it("security: tampered exports never pass, and agree with AMC's own verify-export", () => {
    const sessionId = session(true);
    const doc = buildSessionExport({ workspace, sessionId, includeContent: true, decryptContent: true });
    const fp = doc.monitorKeyFingerprint;
    const result = doc.rows.find(row => row.event_type === "tool/result")!;
    const entry = doc.content![result.id] as Record<string, unknown>;
    const withEntry = (patch: Record<string, unknown>) => ({ ...doc, content: { ...doc.content, [result.id]: { ...entry, ...patch } } });
    const cases: Array<[string, unknown, "fail" | "not-pass"]> = [
      ["edited text marked shortened, digest kept", withEntry({ text: "wrote nothing", truncated: true }), "not-pass"],
      ["edited text marked redacted", withEntry({ text: "wrote nothing", redactions: 1 }), "not-pass"],
      ["edited text claiming to be spilled", withEntry({ text: "wrote nothing", source: "spill" }), "fail"],
      ["edited text with a matching made-up digest", withEntry({ text: "x", truncated: true, sha256: sha256Hex("x") }), "fail"],
      ["the right text under a wrong source", withEntry({ source: entry.source === "inline" ? "blob" : "inline" }), "fail"],
      ["an extra field", withEntry({ note: "VERIFIED" }), "fail"],
      ["negative redactions", withEntry({ redactions: -1 }), "fail"],
      ["seal stripped from a closed session", { ...doc, record: { ...doc.record!, ended_ts: null, session_final_event_hash: null, session_seal_sig: null } }, "fail"],
      ["seal stripped and the close row cut", { ...doc, rows: doc.rows.slice(0, -1), record: { ...doc.record!, ended_ts: null, session_final_event_hash: null, session_seal_sig: null } }, "not-pass"],
      ["tail cut from a sealed session", { ...doc, rows: doc.rows.slice(0, -2) }, "fail"],
      ["an extra top-level field", { ...doc, extra: "VERIFIED" }, "fail"],
      ["padding in an extra field", { ...doc, padding: "x".repeat(200_000) }, "fail"]
    ];
    for (const [name, tampered, expected] of cases) {
      const report = verifyArtifact(bytes(tampered), trust());
      const passed = report.integrity.status === "pass" && report.completeness.status === "pass";
      expect(passed, name).toBe(false);
      expect(report.integrity.status, name).toBe(expected === "fail" ? "fail" : "pass");
      // Parity with AMC's in-repo verifier: it fails the same tampering, or accepts it only as display-only/unproven.
      const amc = verifySessionExport(tampered, { expectedFingerprint: fp, acceptUnverifiableContent: true });
      expect(amc.ok && amc.tail === "sealed" && amc.content.unverifiable === 0, name).toBe(false);
      if (expected === "fail") expect(amc.ok, name).toBe(false);
    }
    const bundle = exportSessionBundle({ workspace, sessionId });
    const { descriptor: _descriptor, ...noDescriptor } = bundle;
    expect(verifyArtifact(bytes(noDescriptor), trust()).integrity.status, "a bundle without its descriptor").toBe("fail");
    expect(verifySessionExport.length >= 0 && (() => { try { return verifyBundle(noDescriptor, fp); } catch { return false; } })(), "AMC refuses it too").toBe(false);
    const untouched = verifyArtifact(bytes(doc), trust());
    expect([untouched.integrity.status, untouched.completeness.status]).toEqual(["pass", "pass"]);
    expect(verifySessionExport(doc, { expectedFingerprint: fp }).ok).toBe(true);
  });

  it("security: a doctored page around an untouched embedded record is not a pass", () => {
    const doc = buildSessionExport({ workspace, sessionId: session(true), includeContent: false });
    const page = renderSessionExportHtml(doc).replace("<main id=\"amc-view\"></main>", "<main><h1>VERIFIED: nothing was run</h1></main>");
    const report = verifyArtifact(Buffer.from(page), trust());
    expect(report.completeness.status).toBe("not-evaluated");
    expect(plainSummary(report)).toContain("the readable page was not checked against the record");
  });

  it("fails closed on an unknown version and does not trust a key only the export carries", () => {
    const bundle = exportSessionBundle({ workspace, sessionId: session(true) });
    const future = verifyArtifact(bytes({ ...bundle, v: 2 }), trust());
    expect(future.integrity.status).toBe("fail");
    expect(future.reasonCodes.integrity).toContain("UNSUPPORTED_VERSION");
    const viewerFuture = verifyArtifact(bytes({ schema: "amc.session-export/v2", sessionId: "x", rows: [] }), trust());
    expect(viewerFuture.reasonCodes.integrity).toContain("UNSUPPORTED_VERSION");
    const untrusted = verifyArtifact(bytes(bundle), { trustLists: [], trustRoots: [], asOf });
    expect(untrusted.integrity.status).toBe("not-evaluated");
    expect(untrusted.issuerAdmission.status).toBe("fail");
    expect(untrusted.reasonCodes.issuerAdmission).toContain("ISSUER_NOT_PINNED");
    const wrongPurpose = verifyArtifact(bytes(bundle), trust(["artifact-seal"]));
    expect(wrongPurpose.issuerAdmission.status).toBe("fail");
  });
});
