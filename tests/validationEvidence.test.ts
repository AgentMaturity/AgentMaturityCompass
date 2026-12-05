import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { mappingEntry, auditRows } from "../src/compliance/mappings/mappingEntry.js";
import { evaluateValidationControl, type ValidationCollection, type ValidationReference } from "../src/compliance/validationControlEvidence.js";
import { buildValidationPackage, verifyValidationPackage } from "../src/audit/validationPackage.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { loadTrustContext } from "../src/trust/trustContext.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { registerValidationCommands } from "../src/audit/validationCli.js";
import { renderValidationBinder } from "../src/audit/validationBinder.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { initWorkspace } from "../src/workspace.js";
import { canonicalize } from "../src/utils/json.js";
import { getPrivateKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { sha256Hex } from "../src/utils/hash.js";
import { openLedger } from "../src/ledger/ledger.js";
import { getSigningPublicKeyPem } from "../src/keys/signingKeys.js";
import type { EvidenceEvent } from "../src/types.js";
import { operatorTrustHome } from "./helpers/trustContext.js";

const input = { workspace: "", agentId: "agent-a", since: 1, now: 10 };
const mapping = mappingEntry("EU_AI_ACT")({
  id: "Art.12", category: "Logging", description: "Record relevant activity",
  packs: [], requirements: [auditRows("RECORDED_ACTIVITY")]
});
const ref: ValidationReference = {
  kind: "session-chain", id: "session-a", digestSha256: "a".repeat(64), ts: 5,
  outcome: "support", facts: { firstRow: 1, lastRow: 3 }
};
const spec = { mapping, section: "Article 12", requirements: [
  { label: "Activity", kinds: ["session-chain"] },
  { label: "Written protocol", provider: true as const }
] };
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("validation control evidence", () => {
  test("requires verified references, lists gaps and makes violations take precedence", () => {
    const evidence: ValidationCollection = { verified: [{ reference: ref }], unverifiable: [] };
    expect(evaluateValidationControl(spec, input.agentId, evidence)).toMatchObject({
      state: "partially evidenced", references: [{ ...ref, verification: "verified" }], unmet: ["Written protocol — to be supplied by the provider"]
    });
    expect(evaluateValidationControl({ ...spec, requirements: spec.requirements.slice(0, 1) }, input.agentId, evidence).state).toBe("evidenced");
    expect(evaluateValidationControl(spec, input.agentId, {
      verified: [], unverifiable: [{ kind: ref.kind, id: ref.id, reason: "Digest did not match" }]
    })).toMatchObject({ state: "not evidenced", references: [], unverifiable: [{ id: ref.id }] });
    expect(evaluateValidationControl(spec, input.agentId, {
      ...evidence, verified: [...evidence.verified, { reference: { ...ref, outcome: "violation" } }]
    }).state).toBe("failed");
  });

  test("checks declared ledger bindings and subject even for otherwise verified rows", () => {
    const now = Date.now();
    const event = { id: ref.id, event_hash: ref.digestSha256, ts: now, payload_inline: null, event_type: "audit", session_id: "s1", meta_json: JSON.stringify({
      agentId: input.agentId, auditType: "RECORDED_ACTIVITY", source: "native", trustTier: "OBSERVED"
    }) } as EvidenceEvent;
    const ledger = { ...spec, requirements: [{ label: "Matching row", kinds: ["ledger-event"] }] };
    const make = (row: EvidenceEvent): ValidationCollection => ({
      verified: [{ event: row, reference: { ...ref, ts: now, kind: "ledger-event" } }], unverifiable: [],
      mappingContext: { workspaceId: "default", since: now - 1, now, monitorKeys: [],
        reader: () => ({ trustList: null }) }
    });
    expect(evaluateValidationControl(ledger, input.agentId, make(event)).state).toBe("evidenced");
    expect(evaluateValidationControl(ledger, "someone-else", make(event)).state).toBe("not evidenced");
    expect(evaluateValidationControl(ledger, input.agentId, make({ ...event, session_id: "system" })).state).toBe("not evidenced");
    expect(evaluateValidationControl(ledger, input.agentId, make({ ...event, meta_json: JSON.stringify({
      agentId: input.agentId, auditType: "RECORDED_ACTIVITY", tenantId: "tenant-b"
    }) })).state).toBe("not evidenced");
    expect(evaluateValidationControl(ledger, input.agentId, make({ ...event, meta_json: '{"agentId":"agent-a"}' })).state).toBe("not evidenced");
  });
});

function preparedWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-validation-"));
  roots.push(root);
  const workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "validation-fixture-only");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

describe("portable package", () => {
  test("distinguishes issuer statements from recorded signed trust-list entries in both outputs", async () => {
    const workspace = preparedWorkspace();
    const home = operatorTrustHome([
      { publicKeyPem: getSigningPublicKeyPem(workspace, "ledger-row"), purposes: ["ledger-row"] }
    ]);
    roots.push(home);
    const trust = loadTrustContext({ env: { AMC_HOME: home } });
    const output = await buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type: "iq-oq-pq", trust });
    expect(output.artifact.body.evidenceKeys).toEqual([
      expect.objectContaining({ purpose: "ledger-row", anchor: "trust-list", trustListId: "test-operator",
        anchorAttribution: "recorded-trust-list-entry" }),
      expect.objectContaining({ purpose: "config-signature", anchorAttribution: "issuer-statement" }),
      expect.objectContaining({ purpose: "artifact-seal", anchorAttribution: "issuer-statement" })
    ]);
    const html = readFileSync(output.binderPath, "utf8");
    expect(html).toContain("trust-list · Recorded signed trust-list entry · admitted · test-operator");
    expect(html).toContain("machine-key-record · Issuer’s statement");
    expect(verifyValidationPackage(readFileSync(output.packagePath), workspaceSelfTrust(workspace), Buffer.from(html)).ok).toBe(true);
  });

  test("records a signed workspace policy violation as failed in the package", async () => {
    const workspace = preparedWorkspace();
    const ledger = openLedger(workspace);
    let rowId: string;
    try {
      ledger.startSession({ sessionId: "system", runtime: "amc", binaryPath: "diagnostic", binarySha256: ref.digestSha256 });
      rowId = ledger.appendEvidence({ sessionId: "system", runtime: "amc", eventType: "audit",
        payload: '{"auditType":"POLICY_VIOLATION"}', inline: true, meta: { trustTier: "OBSERVED" } });
      ledger.sealSession("system");
    } finally {
      ledger.close();
    }
    const output = await buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type: "iq-oq-pq" });
    expect(output.artifact.body.controls.find(control => control.controlId === "oq-guard")).toMatchObject({
      state: "failed", references: [expect.objectContaining({ id: rowId, outcome: "violation", verification: "verified" })]
    });
    expect(verifyValidationPackage(readFileSync(output.packagePath), workspaceSelfTrust(workspace)).ok).toBe(true);
  });

  test("refuses re-signed inconsistent controls and re-signed unrelated HTML", async () => {
    const workspace = preparedWorkspace();
    const output = await buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type: "annex-iv" });
    const trust = workspaceSelfTrust(workspace);
    const key = getPrivateKeyPem(workspace, "artifact-seal");
    type Body = typeof output.artifact.body;
    const signed = (edit: (body: Body) => void, keepBinderHash = false) => {
      const parsed = JSON.parse(readFileSync(output.packagePath, "utf8"));
      edit(parsed.body);
      const { binderSha256, packageDigestSha256, ...content } = parsed.body;
      parsed.body.packageDigestSha256 = sha256Hex(canonicalize(content));
      if (!keepBinderHash) parsed.body.binderSha256 = sha256Hex(renderValidationBinder(parsed.body));
      parsed.digestSha256 = sha256Hex(canonicalize(parsed.body));
      parsed.signature = signHexDigest(parsed.digestSha256, key);
      return Buffer.from(canonicalize(parsed));
    };
    const binder = readFileSync(output.binderPath);
    expect(binder.toString()).toContain(`Package content digest ${output.artifact.body.packageDigestSha256}`);
    expect(verifyValidationPackage(signed(body => {
      for (const key of body.evidenceKeys) delete key.anchorAttribution;
    }), trust).ok).toBe(true);
    expect(verifyValidationPackage(signed(body => {
      body.evidenceKeys[0]!.anchorAttribution = "recorded-trust-list-entry";
    }), trust).ok).toBe(false);
    expect(verifyValidationPackage(signed(body => { body.controls[7]!.state = "evidenced"; }), trust).ok).toBe(false);
    expect(verifyValidationPackage(signed(body => {
      const risk = body.controls.find(control => control.controlId === "annex-iv-5")!;
      const config = risk.references.find(reference => reference.kind === "signed-config")!;
      Object.assign(config, { verification: "unverifiable" });
    }), trust).ok).toBe(false);
    const other = Buffer.from(binder.toString().replace('data-state="not evidenced"', 'data-state="evidenced"'));
    expect(verifyValidationPackage(signed(body => { body.binderSha256 = sha256Hex(other); }, true), trust, other).ok).toBe(false);
  });

  test("prints strings as text and gives each JSON state a matching binder row", () => {
    const attack = '</style><style>body{display:none}</style><img src=x onerror=alert(1)>';
    const control = evaluateValidationControl(spec, input.agentId, {
      verified: [{ reference: { ...ref, id: attack, facts: { name: attack } } }], unverifiable: []
    });
    const html = renderValidationBinder({ type: "annex-iv", agentId: attack,
      generatedAt: input.now, since: input.since, notice: "Records for review.", packageDigestSha256: ref.digestSha256,
      evidenceKeys: [], controls: [control], context: [], unverifiable: [{ kind: "drift", id: attack, reason: "Digest changed" }] });
    expect(html).toContain("Evidence that could not be checked");
    expect(html).toContain("Not evidenced · Written protocol");
    expect(html).toContain('data-state="partially evidenced"');
    expect(html).toContain("&lt;/style&gt;&lt;style&gt;");
    expect(html).not.toContain(attack);
    expect(html.match(/<style>/g)).toEqual(["<style>"]);
    expect(html).not.toMatch(/<script|<img|<link|<iframe|https?:/i);
  });

  test("records applicability from a human owner session and rejects agent credentials and processes", async () => {
    const workspace = preparedWorkspace();
    const { owner } = initUsersConfig({ workspace, username: "fixture-owner", password: "test-only-ABC-44!+xyz" });
    const token = join(workspace, "token");
    writeFileSync(token, createSession({ workspace, user: owner }).token, { mode: 0o600 });
    const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    const options = { workspace, agentId: "default", since: 0, now: Date.now(), type: "annex-iv" as const,
      notApplicable: { controlId: "annex-iv-8", reason: "Applicability determination from the owner", sessionTokenFile: token } };
    try {
      for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
      vi.stubEnv("AMC_EVALUATED_AGENT", "1");
      await expect(buildValidationPackage(options)).rejects.toThrow("requires an interactive operator");
      vi.stubEnv("AMC_EVALUATED_AGENT", "");
      const output = await buildValidationPackage(options);
      expect(output.artifact.body.controls.find(row => row.controlId === "annex-iv-8")).toMatchObject({
        state: "not applicable", applicability: { username: "fixture-owner", reason: options.notApplicable.reason }
      });
      const agent = addUser({ workspace, username: "fixture-agent", password: "test-only-DEF-44!+xyz", roles: ["AGENT"] });
      writeFileSync(token, createSession({ workspace, user: agent }).token);
      await expect(buildValidationPackage({ ...options, out: "agent-claim.json" })).rejects.toThrow("requires an active owner or auditor");
    } finally {
      if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
      else Reflect.deleteProperty(process.stdin, "isTTY");
    }
  });
  test("rejects invalid windows, paths, and collisions before writing another pair", async () => {
    const workspace = preparedWorkspace();
    const options = { workspace, agentId: "default", since: 0, now: Date.now(), type: "iq-oq-pq" as const };
    await expect(buildValidationPackage({ ...options, since: options.now + 1 })).rejects.toThrow("starts after");
    await expect(buildValidationPackage({ ...options, out: "../outside.json" })).rejects.toThrow("escapes");
    await expect(buildValidationPackage({ ...options, out: ".amc/internal.json" })).rejects.toThrow("plain directory");
    await expect(buildValidationPackage({ ...options, agentId: "absent" })).rejects.toThrow("Agent not found");
    const built = await buildValidationPackage({ ...options, out: "reports/evidence.json" });
    const bytes = readFileSync(built.packagePath);
    await expect(buildValidationPackage({ ...options, out: "reports/evidence.json" })).rejects.toThrow("already exists");
    expect(readFileSync(built.packagePath)).toEqual(bytes);
  });

  test("signs the canonical package and HTML, requires a trust pin, and rejects changed bytes", async () => {
    const workspace = preparedWorkspace();
    const output = await buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type: "annex-iv" });
    const bytes = readFileSync(output.packagePath);
    const binder = readFileSync(output.binderPath);
    const trust = workspaceSelfTrust(workspace);
    expect(verifyValidationPackage(bytes, trust, binder).ok).toBe(true);
    expect(verifyValidationPackage(bytes, loadTrustContext({ env: {} })).ok).toBe(false);
    expect(verifyValidationPackage(Buffer.concat([bytes, Buffer.from("\n")]), trust).ok).toBe(false);
    expect(verifyValidationPackage(bytes, trust, Buffer.concat([binder, Buffer.from(" ")])).ok).toBe(false);
    const changed = JSON.parse(bytes.toString("utf8"));
    changed.body.controls[0].state = "evidenced";
    changed.digestSha256 = sha256Hex(canonicalize(changed.body));
    const changedBytes = Buffer.from(canonicalize(changed));
    expect(verifyValidationPackage(changedBytes, trust).ok).toBe(false);
    expect(binder.toString()).toContain("not evidenced");
    expect(binder.toString()).toContain("to be supplied by the provider");
    const disallowed = /\b(certified|certification|compliant|compliance|validated|regulator.approved|tamper.proof)\b/i;
    expect(binder.toString()).not.toMatch(disallowed);
    expect(bytes.toString()).not.toMatch(disallowed);
    expect(readFileSync("src/audit/validationBinder.ts", "utf8").replaceAll("../compliance/", "../")).not.toMatch(disallowed);
    writeFileSync(output.packagePath, changedBytes);
    expect(verifyValidationPackage(readFileSync(output.packagePath), trust).ok).toBe(false);
  });
});


describe("validation CLI", () => {
  function command() {
    const program = new Command("amc");
    registerValidationCommands(program.command("audit").command("binder"));
    return program;
  }

  test("builds and checks a package and binder through the registered JSON actions", async () => {
    const workspace = preparedWorkspace();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const prefix = ["audit", "binder", "validation"];
    await command().parseAsync([...prefix, "build", "--type", "annex-iv", "--agent", "default",
      "--since", "2026-01-01", "--out", "review.json", "--json"], { from: "user" });
    const result = JSON.parse(log.mock.calls.at(-1)?.[0] as string);
    expect(result.artifact.body.type).toBe("annex-iv");
    expect(result.artifact.body.since).toBe(Date.UTC(2026, 0, 1));
    const key = join(workspace, ".amc/keys/artifact-seal.pub");
    await command().parseAsync([...prefix, "verify", result.packagePath, "--pubkey", key,
      "--binder", result.binderPath, "--json"], { from: "user" });
    expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ ok: true, binderChecked: true });
  });

  test("prints artifact paths and verifies with an explicitly pinned trust list", async () => {
    const workspace = realpathSync(preparedWorkspace());
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const prefix = ["audit", "binder", "validation"];
    const packagePath = join(workspace, "review.json");
    const binderPath = join(workspace, "review.html");
    await command().parseAsync([...prefix, "build", "--type", "iq-oq-pq", "--agent", "default", "--out", "review.json"], { from: "user" });
    expect(log.mock.calls.slice(-2)).toEqual([[`Evidence package ${packagePath}`], [`Printable binder ${binderPath}`]]);

    const key = readFileSync(join(workspace, ".amc/keys/artifact-seal.pub"), "utf8");
    const trustHome = operatorTrustHome([{ publicKeyPem: key, purposes: ["artifact-seal"] }]);
    roots.push(trustHome);
    const { roots: [trustRoot] } = JSON.parse(readFileSync(join(trustHome, "trust/trust-roots.json"), "utf8")) as { roots: [string] };
    const verify = [...prefix, "verify", packagePath, "--trust-list", join(trustHome, "trust/amc-trust-list.json"), "--trust-root", trustRoot];
    await command().parseAsync(verify, { from: "user" });
    expect(log).toHaveBeenLastCalledWith("Package signature and control states verified.");
    await command().parseAsync([...verify, "--binder", binderPath], { from: "user" });
    expect(log).toHaveBeenLastCalledWith("Package signature, control states and binder verified.");
  });

  test("compares every changed control against a workspace without publishing another package", async () => {
    const workspace = realpathSync(preparedWorkspace());
    const result = await buildValidationPackage({ workspace, agentId: "default", since: 0, now: Date.now(), type: "iq-oq-pq" });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const prefix = ["audit", "binder", "validation", "verify", result.packagePath, "--json",
      "--pubkey", join(workspace, ".amc/keys/artifact-seal.pub"), "--against", workspace];
    const code = process.exitCode;
    try {
      await command().parseAsync(prefix, { from: "user" });
      expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ ok: true, comparison: { matches: true, differences: [] } });
      const yaml = join(workspace, ".amc/amc.config.yaml");
      writeFileSync(yaml, Buffer.concat([readFileSync(yaml), Buffer.from("\n# changed\n")]));
      await command().parseAsync(prefix, { from: "user" });
      expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ ok: false, comparison: {
        matches: false, differences: expect.arrayContaining([expect.objectContaining({ controlId: "iq-configuration", actual: "not evidenced" })])
      } });
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = code;
    }
  });

  test("returns JSON refusals for invalid dates and incomplete human decisions", async () => {
    const code = process.exitCode;
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const prefix = ["audit", "binder", "validation", "build", "--type", "iq-oq-pq", "--agent", "default", "--json"];
    try {
      await command().parseAsync([...prefix, "--since", "2026-02-31"], { from: "user" });
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toEqual({ ok: false, reason: "The --since date is invalid." });
      await command().parseAsync([...prefix, "--not-applicable", "oq-signing"], { from: "user" });
      expect(JSON.parse(log.mock.calls.at(-1)?.[0] as string)).toMatchObject({ ok: false, reason: expect.stringContaining("together") });
    } finally {
      process.exitCode = code;
    }
  });
});
