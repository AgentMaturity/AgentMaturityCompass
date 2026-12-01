import { afterEach, describe, expect, test, vi } from "vitest";
import { runSmoke } from "../src/e2e/smoke.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { smokeCliEntrypoint } from "../src/e2e/smokeSteps.js";

// The first step stops the smoke right after recording what it saw, so no Studio or vault is started. With
// `bootstrapWritesKey` set, bootstrap instead writes a monitor public key and returns, and the second step records the
// monitor pin its steps run under and stops there.
const seen = vi.hoisted(() => [] as { env?: string; sealedWith?: string }[]);
const pinSeen = vi.hoisted(() => ({ bootstrapWritesKey: false, key: "", pin: undefined as string | undefined }));
vi.mock("../src/bootstrap/bootstrap.js", () => ({
  runBootstrap: vi.fn(async (params: { vaultPassphrase: string; workspace: string }) => {
    seen.push({ env: process.env.AMC_VAULT_PASSPHRASE, sealedWith: params.vaultPassphrase });
    if (!pinSeen.bootstrapWritesKey) throw new Error("stop after recording the passphrase");
    const { keyPaths: paths } = await import("../src/crypto/keys.js");
    const file = paths(params.workspace).monitorPublic;
    const { mkdirSync: mkdir, writeFileSync: write } = await import("node:fs");
    mkdir((await import("node:path")).dirname(file), { recursive: true });
    write(file, pinSeen.key);
    return { reportPath: join(params.workspace, "bootstrap.json") };
  })
}));
vi.mock("../src/e2e/smokeSteps.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/e2e/smokeSteps.js")>()),
  startFakeOpenAiServer: vi.fn(async () => {
    pinSeen.pin = process.env.AMC_EXPECTED_MONITOR_FINGERPRINT;
    throw new Error("stop after recording the monitor pin");
  })
}));

const suitePassphrase = process.env.AMC_VAULT_PASSPHRASE;
const suitePin = process.env.AMC_EXPECTED_MONITOR_FINGERPRINT;
afterEach(() => {
  seen.length = 0;
  pinSeen.bootstrapWritesKey = false;
  pinSeen.pin = undefined;
  if (suitePassphrase === undefined) delete process.env.AMC_VAULT_PASSPHRASE;
  else process.env.AMC_VAULT_PASSPHRASE = suitePassphrase;
  if (suitePin === undefined) delete process.env.AMC_EXPECTED_MONITOR_FINGERPRINT;
  else process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = suitePin;
});

describe("amc e2e smoke --mode local vault passphrase", () => {
  test("in-process steps unlock with the smoke vault's passphrase, not one exported for another workspace", async () => {
    process.env.AMC_VAULT_PASSPHRASE = "passphrase-of-another-workspace";
    const report = await runSmoke({ mode: "local" });
    expect(report.steps[0]).toMatchObject({ id: "workspace-bootstrap", status: "FAIL" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.env).toBe(seen[0]!.sealedWith);
    expect(seen[0]!.env).not.toBe("passphrase-of-another-workspace");
    expect(process.env.AMC_VAULT_PASSPHRASE).toBe("passphrase-of-another-workspace");
  });

  test("leaves AMC_VAULT_PASSPHRASE unset afterwards when it was unset", async () => {
    delete process.env.AMC_VAULT_PASSPHRASE;
    await runSmoke({ mode: "local" });
    expect(seen[0]!.env).toBe(seen[0]!.sealedWith);
    expect("AMC_VAULT_PASSPHRASE" in process.env).toBe(false);
  });
});

describe("amc e2e smoke --mode local monitor pin", () => {
  test("its steps run with the smoke workspace's monitor key pinned, not a pin exported for another workspace", async () => {
    process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = "0".repeat(64);
    pinSeen.bootstrapWritesKey = true;
    pinSeen.key = "-----BEGIN PUBLIC KEY-----\nsmoke-monitor-key\n-----END PUBLIC KEY-----\n";
    const report = await runSmoke({ mode: "local" });
    expect(report.steps.map((step) => [step.id, step.status])).toEqual([["workspace-bootstrap", "PASS"], ["fake-upstream", "FAIL"]]);
    expect(pinSeen.pin).toBe(createHash("sha256").update(pinSeen.key).digest("hex"));
    expect(process.env.AMC_EXPECTED_MONITOR_FINGERPRINT).toBe("0".repeat(64));
  });

  test("leaves AMC_EXPECTED_MONITOR_FINGERPRINT unset afterwards when it was unset", async () => {
    delete process.env.AMC_EXPECTED_MONITOR_FINGERPRINT;
    await runSmoke({ mode: "local" });
    expect("AMC_EXPECTED_MONITOR_FINGERPRINT" in process.env).toBe(false);
  });
});

describe("amc e2e smoke finds the CLI it runs from (run `npm run build` first)", () => {
  test("outside the repository root, it resolves the running package's dist/cli.js, not one under the cwd", () => {
    const cli = smokeCliEntrypoint("/nonexistent-repo-root");
    expect(cli).toBe(join(resolve("."), "dist", "cli.js"));
    expect(existsSync(cli)).toBe(true);
  });
});
