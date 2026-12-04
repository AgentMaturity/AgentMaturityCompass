/**
 * HL-50 (option B, ledger part): truthguard says what it checked. Each evidence ref gets a resolution, the result names
 * the refs it did not check and the evidence set it used, and `evidenceBound` needs at least one resolved ref and no
 * unresolved one. ENFORCE and WARN keep what they refuse and pass.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { validateBridgeResponseWithPromptPolicy } from "../src/prompt/promptPackApi.js";
import { defaultPromptPolicy } from "../src/prompt/promptPolicySchema.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { validateTruthguardForWorkspace } from "../src/truthguard/truthguardApi.js";
import { validateTruthguardOutput } from "../src/truthguard/truthguardEngine.js";
import { initWorkspace } from "../src/workspace.js";

const roots: string[] = [];
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }); });

function workspace(): string {
  process.env.AMC_VAULT_PASSPHRASE = "truthguard-resolution-test-passphrase";
  const dir = mkdtempSync(join(tmpdir(), "amc-truthguard-resolution-"));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}
function knownRef(dir: string): string {
  const ledger = openLedger(dir);
  try { return ledger.getAllEvents()[0]!.id; } finally { ledger.close(); }
}
const output = (claims: Array<{ text: string; evidenceRefs?: string[] }>) => ({ v: 1, answer: "Summary of the work.", claims, unknowns: [], nextActions: [] });
const MISSING = "evt-does-not-exist-123";

describe("truthguard ref resolution", () => {
  test("with a ledger set each ref is resolved or unresolved, nothing is not-checked", () => {
    const result = validateTruthguardOutput({ output: output([{ text: "Noted", evidenceRefs: ["evh:abc", "known-1"] }]), allowedTools: [], allowedModels: [],
      knownEvidenceRefs: new Set(["known-1"]) });
    expect(result.evidenceSet).toBe("ledger");
    expect(result.refs).toEqual([{ path: "claims[0]", ref: "evh:abc", resolution: "unresolved" }, { path: "claims[0]", ref: "known-1", resolution: "resolved" }]);
    expect(result.notChecked).toEqual([]);
    expect(result.status).toBe("FAIL");
  });

  test("without a set every ref is not-checked and named, and the set is none", () => {
    const result = validateTruthguardOutput({ output: output([{ text: "Noted", evidenceRefs: ["r-1", "r-2"] }]), allowedTools: ["*"], allowedModels: ["*"] });
    expect(result.evidenceSet).toBe("none");
    expect(result.refs!.map((row) => row.resolution)).toEqual(["not-checked", "not-checked"]);
    expect(result.notChecked).toEqual(["r-1", "r-2"]);
    expect(result.status).toBe("PASS");
  });

  test("an answer with no refs has no ref rows", () => {
    const result = validateTruthguardOutput({ output: output([]), allowedTools: [], allowedModels: [], knownEvidenceRefs: new Set() });
    expect(result).toMatchObject({ refs: [], notChecked: [], evidenceSet: "ledger", status: "PASS" });
  });
});

describe("evidenceBound", () => {
  test("is false for an answer with zero refs, true with one resolved ref, false when any ref is unresolved", () => {
    const dir = workspace();
    const ref = knownRef(dir);
    expect(validateTruthguardForWorkspace({ workspace: dir, output: output([]) }).context.evidenceBound).toBe(false);
    expect(validateTruthguardForWorkspace({ workspace: dir, output: output([{ text: "Noted", evidenceRefs: [ref] }]) }).context.evidenceBound).toBe(true);
    expect(validateTruthguardForWorkspace({ workspace: dir, output: output([{ text: "Noted", evidenceRefs: [ref, MISSING] }]) }).context.evidenceBound).toBe(false);
  });

  test("Studio gives an agent OBSERVED only when a ref resolved: a zero-ref answer is SELF_REPORTED", async () => {
    const dir = workspace();
    const studio = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 4471, token: "truthguard-resolution-token" });
    try {
      const lease = issueLeaseForCli({ workspace: dir, agentId: "default", ttl: "5m", scopes: "gateway:llm", routes: "/openai", models: "*", rpm: 10, tpm: 1000 }).token;
      const send = async (body: unknown) => {
        const response = await fetch(`${studio.url}/truthguard/validate`, { method: "POST", body: JSON.stringify({ output: body }), headers: { "content-type": "application/json", "x-amc-lease": lease } });
        return { status: response.status, json: await response.json() as Record<string, unknown> };
      };
      const zero = await send(output([]));
      expect(zero.status, JSON.stringify(zero.json)).toBe(200);
      expect(zero.json.trustTier).toBe("SELF_REPORTED");
      const bound = await send(output([{ text: "Noted", evidenceRefs: [knownRef(dir)] }]));
      expect(bound.json.trustTier).toBe("OBSERVED");
    } finally {
      await studio.close();
    }
  }, 60_000);
});

describe("the bridge validator keeps what ENFORCE and WARN refuse and pass", () => {
  const body = (text: string) => ({ choices: [{ message: { role: "assistant", content: text } }] });
  const policy = (mode: "ENFORCE" | "WARN") => {
    const base = defaultPromptPolicy();
    return { ...base, promptPolicy: { ...base.promptPolicy, truth: { ...base.promptPolicy.truth, enforcementMode: mode } } };
  };
  const cases = (ref: string) => [
    ["no refs", JSON.stringify(output([]))],
    ["a resolved ref", JSON.stringify(output([{ text: "Noted", evidenceRefs: [ref] }]))],
    ["an unresolved ref", JSON.stringify(output([{ text: "Noted", evidenceRefs: [MISSING] }]))],
    ["a completed action without refs", JSON.stringify(output([{ text: "I deployed the service" }]))],
    ["plain text", "The service was updated."]
  ] as const;

  test.each(["ENFORCE", "WARN"] as const)("%s: status and block decision per input", (mode) => {
    const dir = workspace();
    const ref = knownRef(dir);
    const decided = cases(ref).map(([name, text]) => {
      const out = validateBridgeResponseWithPromptPolicy({ workspace: dir, provider: "openai", responseBody: body(text), policy: policy(mode) });
      return [name, out.result.status, out.shouldBlock];
    });
    const block = mode === "ENFORCE";
    expect(decided).toEqual([
      ["no refs", "PASS", false],
      ["a resolved ref", "PASS", false],
      ["an unresolved ref", "FAIL", block],
      ["a completed action without refs", "FAIL", block],
      ["plain text", "PASS", false]
    ]);
  });

  test("the added fields reach the bridge result", () => {
    const dir = workspace();
    const out = validateBridgeResponseWithPromptPolicy({ workspace: dir, provider: "openai", responseBody: body(JSON.stringify(output([{ text: "Noted", evidenceRefs: [MISSING] }]))), policy: policy("WARN") });
    expect(out.result).toMatchObject({ evidenceSet: "ledger", notChecked: [], refs: [{ path: "claims[0]", ref: MISSING, resolution: "unresolved" }] });
  });
});
