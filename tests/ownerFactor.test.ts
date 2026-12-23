import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { getVaultSecret, lockVault, unlockVault } from "../src/vault/vault.js";
import { initHostVault, lockHostVault, unlockHostVault, setHostVaultSecret, getHostVaultSecret, listHostVaultSecrets } from "../src/identity/hostVault.js";
import { authenticatorCode } from "../src/auth/totp.js";
import { beginEnrollment, factorGeneration, ownerFactorPath, checkOwnerCode, spareCode, type FactorAccount } from "../src/auth/ownerFactor.js";
import { acceptOwnerLink, issueOwnerLink } from "../src/auth/ownerLink.js";
import { sha256Hex } from "../src/utils/hash.js";

const password = "factor-test-passphrase-local";
const now = 1_850_000_000_000;
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

test("the six digit authenticator matches RFC 6238 appendix B SHA-1 vectors", () => {
  const key = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  for (const [second, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"],
    [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]] as const)
    expect(authenticatorCode(key, second * 1000)).toBe(code);
});

test.each(["workspace", "host"] as const)("a %s link for a first phone counts only with the seal of the open vault, for one account, once", kind => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", password);
  const root = mkdtempSync(join(tmpdir(), "amc-link-"));
  if (kind === "workspace") initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  else initHostVault(root, password);
  const account: FactorAccount = { root, kind, userId: "user_1", username: "Ada" };
  const folder = join(root, kind === "host" ? "host-vault/operator-links" : ".amc/studio/operator-links");
  const files = () => readdirSync(folder).filter(name => name.endsWith(".json")).map(name => join(folder, name));
  const code = issueOwnerLink(account), file = files()[0]!, real = readFileSync(file, "utf8");
  const issued = Date.now(), digest = sha256Hex("written by hand"), { seal } = JSON.parse(real) as { seal: string };
  issueOwnerLink({ ...account, userId: "user_2" }, code);
  const others = readFileSync(files().find(name => name !== file)!, "utf8");
  for (const written of [{ digest, issued }, { digest, issued, seal: "" }, { digest, issued, seal }, { ...JSON.parse(real), issued: issued + 1 }]) {
    writeFileSync(file, JSON.stringify(written));
    for (const typed of ["written by hand", code]) expect(acceptOwnerLink(account, typed)).toBe(false);
  }
  writeFileSync(file, others);
  expect(acceptOwnerLink(account, code)).toBe(false);
  writeFileSync(file, real);
  expect(acceptOwnerLink(account, code)).toBe(true);
  expect(acceptOwnerLink(account, code)).toBe(false);
});

test.each(["workspace", "host"] as const)("%s owner enrollment requires the app, rejects replays and supports single-use recovery", kind => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", password);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const root = mkdtempSync(join(tmpdir(), "amc-factor-"));
  if (kind === "workspace") initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  else initHostVault(root, password);
  const account: FactorAccount = { root, kind, userId: "user_1", username: "Ada" };
  expect(factorGeneration(account)).toBeNull();
  for (const bad of ["", "   ", "invalid"]) expect(() => beginEnrollment(account, bad)).toThrow();
  const setup = beginEnrollment(account);
  expect(setup.view.manualKey).toMatch(/^[A-Z2-7]{32}$/);
  expect(setup.view.qr.length).toBeGreaterThan(20);
  expect(setup.view.qr.every(row => row.length === setup.view.qr.length && /^[01]+$/.test(row))).toBe(true);
  expect(setup.view.recoveryCodes).toHaveLength(8);
  const otp = authenticatorCode(setup.view.manualKey, now);
  expect(setup.confirm("invalid")).toBeNull();
  expect(factorGeneration(account)).toBeNull();
  for (const bad of ["", "   ", "invalid"]) expect(() => beginEnrollment(account, bad)).toThrow();
  const generation = setup.confirm(otp)!;
  expect(generation).toMatch(/^[0-9a-f]{32}$/);
  expect(factorGeneration(account)).toBe(generation);
  expect(checkOwnerCode(account, otp)).toBeNull();
  expect(() => beginEnrollment(account)).toThrow();
  const stored = readFileSync(ownerFactorPath(account), "utf8");
  expect(stored).not.toContain(generation);
  expect(stored).not.toContain(setup.view.manualKey);
  for (const value of setup.view.recoveryCodes) expect(stored).not.toContain(value);
  if (kind === "workspace") {
    expect(getVaultSecret(root, "operatorRoot")).toBeNull();
    lockVault(root);
    expect(() => factorGeneration(account)).toThrow();
    unlockVault(root, password);
  } else {
    expect(listHostVaultSecrets(root)).toEqual([]);
    lockHostVault(root);
    unlockHostVault(root, password);
  }
  vi.setSystemTime(now + 30_000);
  const code = authenticatorCode(setup.view.manualKey, Date.now());
  expect(checkOwnerCode(account, code)).toBe(generation);
  expect(checkOwnerCode(account, code)).toBeNull();
  const copy = { ...account, userId: "user_2" };
  writeFileSync(ownerFactorPath(copy), readFileSync(ownerFactorPath(account)));
  expect(() => factorGeneration(copy)).toThrow();
  vi.setSystemTime(now + 60_000);
  for (let i = 0; i < 5; i++) expect(checkOwnerCode(account, "incorrect")).toBeNull();
  expect(checkOwnerCode(account, authenticatorCode(setup.view.manualKey, Date.now()))).toBeNull();
  vi.setSystemTime(now + 150_000);
  const replacement = beginEnrollment(account, setup.view.recoveryCodes[0]);
  expect(() => beginEnrollment(account, setup.view.recoveryCodes[0])).toThrow();
  expect(checkOwnerCode(account, authenticatorCode(setup.view.manualKey, Date.now()))).toBeNull();
  const renewed = replacement.confirm(authenticatorCode(replacement.view.manualKey, Date.now()));
  expect(renewed).toBeTruthy();
  expect(renewed).not.toBe(generation);
  expect(factorGeneration(account)).toBe(renewed);
  expect(() => beginEnrollment(account, setup.view.recoveryCodes[1])).toThrow();
  if (kind === "workspace") lockVault(root);
  else lockHostVault(root);
});

test.each(["workspace", "host"] as const)("%s: a spare code is looked at, then taken off the list, and the linked phone stays", kind => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", password);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const root = mkdtempSync(join(tmpdir(), "amc-spare-code-"));
  if (kind === "workspace") initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  else initHostVault(root, password);
  const account: FactorAccount = { root, kind, userId: "user_1", username: "Ada" };
  const setup = beginEnrollment(account);
  const phoneCode = () => authenticatorCode(setup.view.manualKey, Date.now());
  const linked = setup.confirm(phoneCode());
  const [first, second, third, fourth] = setup.view.recoveryCodes as [string, string, string, string];
  // Looking at a code changes nothing. It says how many stay when this one is used.
  const before = readFileSync(ownerFactorPath(account), "utf8");
  expect(spareCode(account, first, false)).toEqual({ left: 7, phoneWorks: true });
  expect(readFileSync(ownerFactorPath(account), "utf8")).toBe(before);
  expect(spareCode(account, ` ${first.toLowerCase().replaceAll("-", " ")} `, true)).toEqual({ left: 7, phoneWorks: true });
  expect(spareCode(account, first, true)).toEqual({ refused: "wrong" });
  expect(spareCode(account, second, true)).toEqual({ left: 6, phoneWorks: true });
  expect(() => beginEnrollment(account, second)).toThrow("Use a current recovery code.");
  // The phone and the sessions that depend on it are the same as before.
  expect(factorGeneration(account)).toBe(linked);
  vi.setSystemTime(now + 30_000);
  expect(checkOwnerCode(account, phoneCode())).toBe(linked);
  // Five wrong codes in a row close the list for a minute, for the phone too.
  for (let i = 0; i < 5; i++) expect(spareCode(account, "not a code", false)).toEqual({ refused: "wrong" });
  expect(spareCode(account, third, true)).toEqual({ refused: "paused" });
  vi.setSystemTime(now + 60_000);
  expect(checkOwnerCode(account, phoneCode())).toBeNull();
  vi.setSystemTime(now + 120_000);
  expect(spareCode(account, third, false)).toEqual({ left: 5, phoneWorks: true });
  // Somebody began to link another phone and stopped: the old one is off, the codes still count.
  beginEnrollment(account, third);
  expect(spareCode(account, fourth, false)).toEqual({ left: 4, phoneWorks: false });
  if (kind === "workspace") lockVault(root);
  else lockHostVault(root);
});

test("a second host process keeps both the paired authenticator and a newly saved secret", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-operator-process-"));
  initHostVault(root, password);
  const account: FactorAccount = { kind: "host", root, userId: "user_1", username: "Ada" };
  const second = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { beginEnrollment } from "./dist/auth/ownerFactor.js";
    import { authenticatorCode } from "./dist/auth/totp.js";
    import { setHostVaultSecret } from "./dist/identity/hostVault.js";
    const account = JSON.parse(process.argv[1]);
    setHostVaultSecret(account.root, "other", "other-value");
    const setup = beginEnrollment(account);
    if (!setup.confirm(authenticatorCode(setup.view.manualKey, Date.now()))) throw new Error("confirmation failed");
  `, JSON.stringify(account)], { env: { ...process.env, AMC_HOST_VAULT_PASSPHRASE: password } });
  expect(second.status).toBe(0);
  setHostVaultSecret(root, "primary", "primary-value");
  lockHostVault(root);
  unlockHostVault(root, password);
  expect(getHostVaultSecret(root, "other")).toBe("other-value");
  expect(getHostVaultSecret(root, "primary")).toBe("primary-value");
  expect(Boolean(factorGeneration(account))).toBe(true);
  lockHostVault(root);
}, 30000);

test("host setup creates a private parent before locking and refuses redirected directories", () => {
  const base = mkdtempSync(join(tmpdir(), "amc-host-parent-"));
  const root = join(base, "new", "host");
  initHostVault(root, password);
  lockHostVault(root);
  expect(existsSync(join(root, "host-vault", "vault.amcvault"))).toBe(true);
  if (process.platform === "win32") return;
  expect(statSync(root).mode & 0o077).toBe(0);
  const destination = join(base, "destination"), redirected = join(base, "redirected");
  mkdirSync(destination);
  symlinkSync(destination, redirected);
  expect(() => initHostVault(redirected, password)).toThrow(/real host directory/);
  expect(existsSync(join(destination, "host-vault"))).toBe(false);
  const next = join(base, "next");
  mkdirSync(next);
  symlinkSync(destination, join(next, "host-vault"));
  expect(() => initHostVault(next, password)).toThrow(/symlink/);
  expect(existsSync(join(destination, "vault.amcvault"))).toBe(false);
});
