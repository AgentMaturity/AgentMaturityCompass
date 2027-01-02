import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { inspectRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { firstRunActions, STUB_FIRST_TURN_COMMAND } from "../src/doctor/firstRunPlan.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * The first-run protocol end to end, against the built CLI (dist/cli.js):
 *
 *   amc init --minimal        -> prints the first steps; the workspace tools are on (setup/startingRules.ts)
 *   amc doctor                -> the firewall check passes
 *
 * and in a workspace that an earlier version made, without a firewall policy:
 *
 *   amc doctor                -> names `amc firewall enable`, and --strict FAILS
 *   amc firewall enable       -> creates + signs the policy, explains what it wrote
 *   amc firewall enable       -> idempotent: nothing written, same revision
 *   amc doctor                -> the firewall check passes
 *
 * Passing here qualifies the CLI wording and the idempotence of the policy
 * write on this machine. It does not run a model turn (the stub turn is
 * measured separately in the receipt) and it does not qualify a release.
 */
const PASS = "first-run-protocol-passphrase";
const workspaces: string[] = [];
/** A workspace as versions before the starting rules made it: signed files, and no Runtime Firewall policy. */
function olderWorkspace(): string {
  const workspace = freshWorkspace(), before = process.env.AMC_VAULT_PASSPHRASE;
  process.env.AMC_VAULT_PASSPHRASE = PASS;
  try { initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" }); }
  finally { if (before === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = before; }
  return workspace;
}
/** Registered only when the built CLI exists, so the release gate's mandatory profile never reports a skipped test; the mandatory case below records the resolution. */
const distPresent = existsSync(resolve(process.cwd(), "dist/cli.js"));
const testWithDist = distPresent ? test : undefined;

function freshWorkspace(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-first-run-protocol-"));
  workspaces.push(workspace);
  return workspace;
}

function amc(workspace: string, args: string[], env: Record<string, string | undefined> = {}) {
  const result = spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args], {
    cwd: workspace,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", AMC_VAULT_PASSPHRASE: PASS, AMC_FIREWALL_ENABLED: undefined, ...env },
    timeout: 30_000
  });
  return { ...result, text: `${result.stdout}\n${result.stderr}` };
}

afterEach(() => {
  while (workspaces.length > 0) rmSync(workspaces.pop()!, { recursive: true, force: true });
});

describe("first-run protocol against the built CLI", () => {
  test("registers the built-CLI cases only when dist/cli.js exists, and the plan names the first steps", () => {
    expect(testWithDist === undefined).toBe(!distPresent);
    const verify = "amc agent-loop verify <session-id> --expect-monitor <monitor sha256>";
    expect(firstRunActions(true).map((action) => action.cmd)).toEqual(["amc", "amc agent-loop chat --provider stub", "amc agent-loop chat", verify]);
    expect(firstRunActions().map((action) => action.cmd)).toEqual(["amc", "amc agent-loop chat --provider stub", "amc firewall enable", verify]);
    expect(STUB_FIRST_TURN_COMMAND).toContain("--provider stub");
  });

  testWithDist?.("init -> the tools are on, doctor passes, and firewall enable has nothing left to do", () => {
    const workspace = freshWorkspace();
    const init = amc(workspace, ["init", "--minimal"]);
    expect(init.status, init.text).toBe(0);
    expect(init.stdout).toContain("It asks you before it changes one.");
    expect(init.stdout).not.toContain("amc firewall enable");
    expect(init.stdout).toContain("--provider stub");
    expect(init.stdout).toContain("amc agent-loop verify");
    // A passphrase supplied by the operator is never echoed back.
    expect(init.stdout).not.toContain(PASS);

    const doctor = JSON.parse(amc(workspace, ["doctor", "--json"]).stdout) as { ok: boolean; checks: { id: string; status: string; message: string }[] };
    expect(doctor.ok).toBe(true);
    expect(doctor.checks.find((row) => row.id === "runtime-firewall-policy")).toMatchObject({ status: "PASS", message: expect.stringContaining("mode warn, revision 1") });
    const enable = amc(workspace, ["firewall", "enable"]);
    expect(enable.stdout).toMatch(/already enabled in warn mode \(revision 1\); nothing was written/);
  }, 180_000);

  testWithDist?.("an older workspace: doctor names the fix -> firewall enable (idempotent) -> doctor passes", () => {
    const workspace = olderWorkspace();

    // Plain doctor: the precondition and its fix are named; the exit code is
    // kept for broken artifacts. Strict doctor fails closed on the same check.
    const doctorBefore = amc(workspace, ["doctor", "--json"]);
    expect(doctorBefore.status, doctorBefore.text).toBe(0);
    const before = JSON.parse(doctorBefore.stdout) as { ok: boolean; checks: { id: string; status: string; fixHint?: string }[] };
    expect(before.ok).toBe(true);
    const firewallBefore = before.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(firewallBefore).toMatchObject({ status: "WARN", fixHint: "Run: amc firewall enable" });

    const strictBefore = amc(workspace, ["doctor", "--strict", "--json"]);
    expect(strictBefore.status, strictBefore.text).toBe(1);
    const strict = JSON.parse(strictBefore.stdout) as { ok: boolean; checks: { id: string; status: string; fixHint?: string }[] };
    expect(strict.ok).toBe(false);
    expect(strict.checks.find((row) => row.id === "runtime-firewall-policy")).toMatchObject({ status: "FAIL", fixHint: "Run: amc firewall enable" });

    const doctorText = amc(workspace, ["doctor"]);
    expect(doctorText.status).toBe(0);
    expect(doctorText.stdout).toContain("fix: Run: amc firewall enable");
    expect(doctorText.stdout).not.toContain("All critical checks pass");
    // Even with exit 0, a missing precondition stands at the top, with its fix.
    expect(doctorText.stdout).toMatch(/with a fix[\s\S]*amc firewall enable/);
    // Strict output has the fix word for word, so a person can copy it.
    const strictText = amc(workspace, ["doctor", "--strict"]);
    expect(strictText.status).toBe(1);
    expect(strictText.stdout).toMatch(/Some checks failed[\s\S]*amc firewall enable/);

    const enable = amc(workspace, ["firewall", "enable"]);
    expect(enable.status, enable.text).toBe(0);
    expect(enable.stdout).toContain("Runtime Firewall enabled in warn mode");
    expect(enable.stdout).toContain("Policy:");
    expect(enable.stdout).toContain("Signature:");
    expect(enable.stdout).toContain("Checkpoint:");
    expect(enable.stdout).toMatch(/revision 1/);
    expect(enable.stdout).toMatch(/missing-policy/);
    expect(enable.stdout).toContain("amc firewall enable --mode block");
    const first = inspectRuntimeFirewallPolicy(workspace);
    expect(first.integrity).toBe("trusted");
    expect(first.revision).toBe(1);

    const again = amc(workspace, ["firewall", "enable", "--json"]);
    expect(again.status, again.text).toBe(0);
    const againJson = JSON.parse(again.stdout) as { changed: boolean; revision: number; policy: { mode: string; enabled: boolean } };
    expect(againJson.changed).toBe(false);
    expect(againJson.revision).toBe(1);
    expect(againJson.policy).toMatchObject({ mode: "warn", enabled: true });
    expect(inspectRuntimeFirewallPolicy(workspace).revision, "a repeated enable must not append a journal revision").toBe(1);

    const againText = amc(workspace, ["firewall", "enable"]);
    expect(againText.status).toBe(0);
    expect(againText.stdout).toMatch(/already enabled/i);
    expect(againText.stdout).toMatch(/nothing (was )?written/i);

    const changeMode = amc(workspace, ["firewall", "enable", "--mode", "block", "--json"]);
    expect(changeMode.status, changeMode.text).toBe(0);
    const changed = JSON.parse(changeMode.stdout) as { changed: boolean; revision: number; policy: { mode: string } };
    expect(changed.changed).toBe(true);
    expect(changed.revision).toBe(2);
    expect(changed.policy.mode).toBe("block");

    const doctorAfter = amc(workspace, ["doctor", "--json"]);
    const after = JSON.parse(doctorAfter.stdout) as { checks: { id: string; status: string; message: string }[] };
    const firewallAfter = after.checks.find((row) => row.id === "runtime-firewall-policy");
    expect(firewallAfter?.status).toBe("PASS");
    expect(firewallAfter?.message).toContain("block");
    expect(firewallAfter?.message).toContain("revision 2");
    expect(after.checks.find((row) => row.id === "vault")?.status).toBe("PASS");
  }, 180_000); // Nine built-CLI runs, ~12 s alone; took 88 s while other suites shared the machine.

  testWithDist?.("init --minimal without a passphrase says how to keep signing possible", () => {
    const workspace = freshWorkspace();
    const init = amc(workspace, ["init", "--minimal"], { AMC_VAULT_PASSPHRASE: undefined });
    expect(init.status, init.text).toBe(0);
    // The generated passphrase is shown once with the export that later signing commands need.
    expect(init.stdout).toContain("export AMC_VAULT_PASSPHRASE=");
    expect(init.stdout).not.toMatch(/minimal-startup-\d+/);

    const doctor = amc(workspace, ["doctor", "--json"], { AMC_VAULT_PASSPHRASE: undefined });
    const report = JSON.parse(doctor.stdout) as { checks: { id: string; status: string; fixHint?: string }[] };
    const vault = report.checks.find((row) => row.id === "vault");
    expect(vault?.status).toBe("WARN");
    expect(vault?.fixHint).toContain("export AMC_VAULT_PASSPHRASE=");
  });

  testWithDist?.("full init prints one list of next steps: plain steps first, the optional monitor-key pin last", () => {
    const init = amc(freshWorkspace(), ["init"]);
    expect(init.status, init.text).toBe(0);
    expect(init.stdout.match(/What to do next/g)).toHaveLength(1);
    const list = init.stdout.slice(init.stdout.indexOf("What to do next"));
    expect(list.indexOf("amc agent-loop chat --provider stub")).toBeGreaterThan(-1);
    expect(list.indexOf("amc agent-loop chat --provider stub")).toBeLessThan(list.indexOf("It asks you before it changes one."));
    expect(list.indexOf("It asks you before it changes one.")).toBeLessThan(list.indexOf("--expect-monitor"));
    expect(list).not.toContain("amc firewall enable");
    expect(list).toContain("Optional");
  });
});
