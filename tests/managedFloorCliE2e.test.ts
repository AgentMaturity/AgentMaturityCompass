/**
 * HP-22 end to end: the built CLI (`node dist/cli.js`), spawned as its own process, with the organisation folder moved
 * to a temporary one by a test-only loader hook (tests/fixtures/managed/pathsHook.mjs swaps dist/managed/managedPaths.js
 * for a stub that names the folder and accepts this test's uid as the owner). Nothing in dist is changed; no real
 * root-owned folder is touched. Exercised: sign, verify, show, a native run refused by the model list, a run refused
 * by signing.required, and a refused floor that blocks a run while show, verify, session show, agent-loop verify, session
 * export and amc verify work.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initWorkspace } from "../src/workspace.js";
import { layerBase, orgKey, policyBody } from "./helpers/managedLayer.js";

const CLI = resolve("dist/cli.js");
const HOOK = resolve("tests/fixtures/managed/pathsHook.mjs");
let root: string, floorRoot: string, workspace: string, org: string, folder: string, env: NodeJS.ProcessEnv;

function cli(args: string[], extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, ["--import", HOOK, CLI, ...args], { cwd: workspace, env: { ...env, ...extra }, encoding: "utf8", timeout: 120_000 });
  return { status: result.status, out: result.stdout, err: result.stderr, all: `${result.stdout}\n${result.stderr}` };
}

function install(name: string, from: string): void {
  copyFileSync(from, join(folder, name));
  chmodSync(join(folder, name), 0o644);
}

beforeAll(() => {
  // Only the organisation folder needs a chain the loader trusts (layerBase); the workspace stays in the temp folder.
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-e2e-")));
  floorRoot = realpathSync(mkdtempSync(join(layerBase(), "amc-hp22-e2e-floor-")));
  workspace = join(root, "ws"); org = join(root, "org"); folder = join(floorRoot, "system", "managed");
  for (const dir of [workspace, org, join(root, "home"), join(root, "creds")]) mkdirSync(dir, { recursive: true });
  mkdirSync(folder, { recursive: true, mode: 0o755 });
  chmodSync(join(floorRoot, "system"), 0o755); chmodSync(folder, 0o755);
  const stub = join(root, "managedPathsStub.mjs");
  writeFileSync(stub, [`export const MANAGED_DIR = ${JSON.stringify(folder)};`,
    `export function trustedOwner(uid) { return uid === 0 || uid === ${process.getuid!()}; }`,
    "export function writableByThisProcess() { return false; }"].join("\n"));
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-e2e-pass";
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(workspace, "default");
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, "home"), LANG: "en_US.UTF-8", TERM: "xterm-256color",
    AMC_HOME: process.env.AMC_HOME, AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE,
    AMC_VAULT_REMEMBER_FILE: join(root, "remember.json"), AMC_TEST_MANAGED_PATHS_STUB: stub };
}, 120_000);

afterAll(() => { for (const dir of [root, floorRoot]) if (dir) rmSync(dir, { recursive: true, force: true }); });

const run = (extra: NodeJS.ProcessEnv = {}) => cli(["agent-loop", "run", "hello", "--provider", "stub", "--credentials-home", join(root, "creds"), "--json"], extra);

// Every test here launches the built CLI several times; on a loaded CI runner one launch takes seconds.
describe("the organisation floor through the built CLI", { timeout: 180_000 }, () => {
  let sessionId = "";

  it("runs a native session with no floor installed", () => {
    expect(cli(["managed", "show"]).out).toMatch(/No organisation floor is installed/);
    const result = run();
    expect(result.status, result.all).toBe(0);
    sessionId = (JSON.parse(result.out) as { sessionId: string }).sessionId;
    expect(sessionId).toMatch(/\S/);
  });

  it("signs and verifies a policy, then a run is refused by the model list and show names the floor", () => {
    const key = orgKey();
    writeFileSync(join(org, "org.pem"), key.privateKeyPem);
    writeFileSync(join(org, "policy.json"), JSON.stringify(policyBody({ models: { allow: [{ provider: "anthropic", origins: ["https://api.anthropic.com"], models: ["claude-*"] }] } })));
    const signed = cli(["managed", "sign", join(org, "policy.json"), "--key", join(org, "org.pem"), "--out", join(org, "managed-policy.json")]);
    expect(signed.status, signed.all).toBe(0);
    writeFileSync(join(org, "managed-roots.json"), JSON.stringify({ type: "amc.managed-roots", version: 1, roots: [key.keyId], threshold: 1 }));
    const verified = cli(["managed", "verify", join(org, "managed-policy.json"), "--roots", join(org, "managed-roots.json")]);
    expect(verified.out, verified.all).toMatch(/Verified organisation policy acme-eng #7/);
    expect(cli(["managed", "verify", join(org, "managed-policy.json"), "--root", "0".repeat(64)]).status).toBe(1);
    install("managed-roots.json", join(org, "managed-roots.json"));
    install("managed-policy.json", join(org, "managed-policy.json"));
    const show = JSON.parse(cli(["managed", "show", "--json"]).out) as { state: string; policy: { label: string } };
    expect(show).toMatchObject({ state: "active", policy: { label: "acme-eng #7" } });
    const refused = run();
    expect(refused.status).not.toBe(0);
    expect(refused.all).toMatch(/"code": "AMC_MANAGED_MODEL_REFUSED"/);
    // The refusal is signed into the session, so session show says which model and why.
    const shown = cli(["session", "show", (JSON.parse(refused.out) as { sessionId: string }).sessionId]);
    expect(shown.all).toMatch(/managed-floor: models\.allow does not list stub\//);
  });

  it("refuses AMC_NO_SIGN=1 at session start under signing.required", () => {
    const key = orgKey();
    writeFileSync(join(org, "org2.pem"), key.privateKeyPem);
    writeFileSync(join(org, "policy2.json"), JSON.stringify(policyBody({ signing: { required: true } })));
    expect(cli(["managed", "sign", join(org, "policy2.json"), "--key", join(org, "org2.pem"), "--out", join(org, "p2.json")]).status).toBe(0);
    writeFileSync(join(org, "roots2.json"), JSON.stringify({ type: "amc.managed-roots", version: 1, roots: [key.keyId], threshold: 1 }));
    install("managed-roots.json", join(org, "roots2.json"));
    install("managed-policy.json", join(org, "p2.json"));
    const refused = run({ AMC_NO_SIGN: "1" });
    expect(refused.status).not.toBe(0);
    expect(refused.all).toMatch(/managed-floor: signing\.required is true \(acme-eng #7\)/);
  });

  it("a refused floor blocks a run, while show, verify, session show, agent-loop verify, export and amc verify still work", () => {
    rmSync(join(folder, "managed-roots.json"));
    const refused = run();
    expect(refused.status).not.toBe(0);
    expect(refused.all).toMatch(/managed-floor: the organisation floor installed on this machine cannot be used/);
    const show = cli(["managed", "show"]);
    expect(show.status).toBe(1);
    expect(show.out).toMatch(/key pin .* is missing/);
    expect(cli(["managed", "verify", join(org, "p2.json"), "--roots", join(org, "roots2.json")]).status).toBe(0);
    const session = cli(["session", "show", sessionId]);
    expect(session.status, session.all).toBe(0);
    const verify = cli(["agent-loop", "verify", sessionId]);
    expect(verify.all).toMatch(/managed floor {7}no managed floor recorded/);
    const exported = cli(["session", "export", sessionId, "--out", join(root, "export.json")]);
    expect(exported.status, exported.all).toBe(0);
    const verifyAll = cli(["verify"]);
    expect(verifyAll.all).not.toMatch(/managed-floor/);
  });
});
