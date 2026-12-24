import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { runBootstrap, type BootstrapOptions } from "../src/bootstrap/bootstrap.js";
import { getMode, setMode } from "../src/mode/mode.js";

/** `amc bootstrap` asks about the folder that it is given, so a container whose workspace runs for agents starts again. */
const LOADED_MS = 240_000, PASSPHRASE = "bootstrap-again-passphrase", roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function folder(name: string): string {
  const root = mkdtempSync(join(tmpdir(), `amc-bootstrap-${name}-`));
  roots.push(root);
  return root;
}
const options = (workspace: string, more: Partial<BootstrapOptions> = {}): BootstrapOptions => ({ workspace, vaultPassphrase: PASSPHRASE, ownerUsername: "ana",
  ownerPassword: "first-owner-password", lanMode: true, bind: "0.0.0.0", studioPort: 3212, allowedCidrs: ["10.0.0.0/8"], enableNotary: false,
  notaryBaseUrl: "http://127.0.0.1:1", notaryRequiredAttestation: "SOFTWARE", notaryAuthSecret: null, ...more });
const tree = (workspace: string): Record<string, string> => Object.fromEntries(readdirSync(join(workspace, ".amc"), { recursive: true, encoding: "utf8" })
  .map((name) => join(workspace, ".amc", name)).filter((path) => !path.endsWith("-shm") && statSync(path).isFile()) // Every reader of the database changes that file.
  .map((path) => [path, readFileSync(path).toString("base64")]));
/** The program as a container starts it, from a folder of the caller's choice. */
function amc(cwd: string, workspace: string): { status: number | null; said: string } {
  const secrets = folder("secrets"), file = (name: string, value: string) => { const path = join(secrets, name); writeFileSync(path, value, { mode: 0o600 }); return path; };
  const out = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), "bootstrap", "--workspace", workspace],
    { cwd, input: "", encoding: "utf8", timeout: 180_000, env: { ...process.env, NO_COLOR: "1", AMC_NO_AUTO_REBUILD: "1", AMC_VAULT_PASSPHRASE: undefined, AMC_VAULT_PASSPHRASE_FILE: file("vault", PASSPHRASE), AMC_LAN_MODE: "true", AMC_BIND: "0.0.0.0",
      AMC_STUDIO_PORT: "3212", AMC_ALLOWED_CIDRS: "10.0.0.0/8", AMC_BOOTSTRAP_OWNER_USERNAME_FILE: file("user", "ana"), AMC_BOOTSTRAP_OWNER_PASSWORD_FILE: file("password", "first-owner-password") } });
  return { status: out.status, said: `${out.stdout}\n${out.stderr}` };
}

test("a workspace that is set up and runs for agents stays as it is, and one that lacks something names it", async () => {
  const workspace = folder("ws");
  expect((await runBootstrap(options(workspace)))?.reportPath).toContain("bootstrap_");
  setMode(workspace, "agent");
  const before = tree(workspace);
  expect(await runBootstrap(options(workspace))).toBeNull();
  expect(tree(workspace)).toEqual(before);

  await expect(runBootstrap(options(workspace, { allowedCidrs: ["192.168.0.0/16"] }))).rejects.toThrow("still has to write studio/lan.yaml.");
  await expect(runBootstrap(options(workspace, { enableNotary: true, notaryAuthSecret: "notary-word" }))).rejects.toThrow("still has to write trust.yaml.");
  const budgets = join(workspace, ".amc", "budgets.yaml"), aside = join(folder("aside"), "budgets.yaml");
  renameSync(budgets, aside);
  const without = tree(workspace);
  await expect(runBootstrap(options(workspace))).rejects.toThrow(/^Setting up \S+ still has to write budgets\.yaml\. That is blocked in agent mode\. Switch to owner mode with: amc mode owner$/);
  expect(tree(workspace)).toEqual(without);
}, LOADED_MS);

test("the command asks the workspace that it names, not the folder it is started in", async () => {
  const workspace = folder("ws"), other = folder("other");
  await runBootstrap(options(workspace));
  setMode(other, "agent");
  const first = amc(other, workspace);
  expect(first.status, first.said).toBe(0);
  expect(first.said).toContain("Bootstrap completed");

  setMode(workspace, "agent");
  const before = tree(workspace), again = amc(folder("elsewhere"), workspace);
  expect(again.status, again.said).toBe(0);
  expect(again.said).toContain("This project is set up already and runs for agents, so nothing was changed.");
  expect(tree(workspace)).toEqual(before);

  const fresh = folder("fresh");
  setMode(fresh, "agent");
  const refused = amc(folder("elsewhere"), fresh);
  expect(refused.status, refused.said).not.toBe(0);
  expect(refused.said).toContain("still has to write the vault, the owner, action-policy.yaml and ");
  expect(readdirSync(join(fresh, ".amc"))).toEqual(["mode.json"]);
  expect(getMode(fresh)).toBe("agent");
}, LOADED_MS);
