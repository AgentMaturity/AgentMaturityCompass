/**
 * `amc user password <name> --spare-code` as a person meets it: the built command in a real terminal, with the passphrase
 * of the vault saved on this computer. The codes come from the linking while the test runs, and no failure prints one.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { authenticateUser, initUsersConfig, listUsers, usersConfigPath } from "../src/auth/authApi.js";
import { beginEnrollment, ownerFactorPath, type FactorAccount } from "../src/auth/ownerFactor.js";
import { recoveryWords as words } from "../src/auth/passwordRecoveryWords.js";
import { authenticatorCode } from "../src/auth/totp.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { rememberVaultPassphrase } from "../src/vault/passphraseStore.js";
import { initWorkspace } from "../src/workspace.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const driver = fileURLToPath(new URL("./fixtures/nativeInteractiveTasksPty.py", import.meta.url));
const OLD = "ada-old-pass-12345", NEW = "ada-new-pass-67890";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(): { root: string; account: FactorAccount; codes: string[] } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-way-back-terminal-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: root, username: "ada", password: OLD });
  const account: FactorAccount = { kind: "workspace", root, userId: listUsers(root)[0]!.userId, username: "ada" };
  const { view, confirm } = beginEnrollment(account);
  confirm(authenticatorCode(view.manualKey, Date.now()));
  rememberVaultPassphrase(root, process.env.AMC_VAULT_PASSPHRASE!);
  return { root, account, codes: view.recoveryCodes };
}
/** The person's own shell: no agent around it, and the passphrase only in the store. */
const shell = (): NodeJS.ProcessEnv => ({ ...process.env, ...Object.fromEntries(AGENT_ENV_MARKERS.map(marker => [marker, ""])),
  AMC_VAULT_PASSPHRASE: "", AMC_CREDENTIALS_FILE: join(process.env.AMC_HOME!, "credentials.yaml"), NO_COLOR: "1", FORCE_COLOR: "0", TERM: "dumb" });
const hidden = (text: string, codes: string[]): string => codes.reduce((rest, code) => rest.replaceAll(new RegExp(code.replaceAll("-", "[- ]?"), "gi"), "<code>"), text);

async function terminal(root: string, args: string[], codes: string[], actions: { waitFor: string; send?: string }[]): Promise<{ code: number; output: string }> {
  const env = shell(), child = spawn("python3", [driver], { cwd: root, env, stdio: "pipe", shell: false });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => { stdout += text; });
  child.stdin.end(JSON.stringify({ cwd: root, command: [process.execPath, cli, "user", "password", ...args], env, actions, waitSeconds: 60 }));
  await new Promise(done => child.once("close", done));
  const result = JSON.parse(stdout) as { code: number; output: string; failure: string | null };
  if (result.failure) throw new Error(hidden(`${result.failure}\n${result.output}`, codes));
  return { code: result.code, output: result.output.replaceAll(/\s+/g, " ") };
}
const shown = (output: string, code: string): boolean => hidden(output, [code]) !== output;
const signsIn = (root: string, password: string): boolean => authenticateUser({ workspace: root, username: "ada", password }).ok;

test("a person says yes to the saved passphrase, types a code and a new password, and signs in with it", async () => {
  const { root, codes } = workspace();
  const { code, output } = await terminal(root, ["ada", "--spare-code"], codes, [
    { waitFor: "Open them with the passphrase saved in", send: "y\r" },
    { waitFor: "Spare code for ada", send: `${codes[0]!.toLowerCase().replaceAll("-", " ")}\r` },
    { waitFor: "Password for ada", send: `${NEW}\r` }, { waitFor: "Repeat the password for ada", send: `${NEW}\r` },
    { waitFor: "New password saved for ada" }]);
  expect(code).toBe(0);
  expect(output).toContain("That spare code is used up; 7 are left. Sign in as usual. AMC still asks for the code from your authenticator.");
  expect([shown(output, codes[0]!), output.includes(NEW)]).toEqual([false, false]);
  expect([signsIn(root, OLD), signsIn(root, NEW)]).toEqual([false, true]);
}, 120_000);

test("the command without --spare-code tells somebody who types a wrong current password how to get back in", async () => {
  const { root, codes } = workspace(), before = readFileSync(usersConfigPath(root), "utf8");
  const { code, output } = await terminal(root, ["ada"], codes, [
    { waitFor: "Open them with the passphrase saved in", send: "y\r" },
    { waitFor: "Password for ada", send: `${NEW}\r` }, { waitFor: "Repeat the password for ada", send: `${NEW}\r` },
    { waitFor: "Current password for ada", send: "not-the-old-pass-1\r" }, { waitFor: "New password beside ada" }]);
  expect(code).toBe(1);
  expect(output).toContain(words.forgotten("ada"));
  expect(readFileSync(usersConfigPath(root), "utf8")).toBe(before);
}, 120_000);

test("no to the saved passphrase leaves everything as it was, and the words say that a code does not replace it", async () => {
  const { root, codes, account } = workspace(), before = [usersConfigPath(root), ownerFactorPath(account)].map(path => readFileSync(path, "utf8"));
  const { code, output } = await terminal(root, ["ada", "--spare-code"], codes, [
    { waitFor: "Open them with the passphrase saved in", send: "n\r" }, { waitFor: "Vault left locked" }]);
  expect(code).toBe(1);
  expect(output).toContain(words.vault);
  expect(output).not.toContain("Spare code for ada");
  expect([usersConfigPath(root), ownerFactorPath(account)].map(path => readFileSync(path, "utf8"))).toEqual(before);
}, 120_000);

test("a program without a terminal gets no question, and a code on the command line is refused in own words and never shown", () => {
  const { root, codes, account } = workspace(), before = [usersConfigPath(root), ownerFactorPath(account)].map(path => readFileSync(path, "utf8"));
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, "user", "password", ...args], { cwd: root, encoding: "utf8", input: `${codes[0]}\n${NEW}\n${NEW}\n`, env: shell() });
    const output = `${stdout}${stderr}`;
    expect([status, shown(output, codes[0]!)]).toEqual([1, false]);
    return output.replaceAll(/\s+/g, " ");
  };
  expect(run("ada", "--spare-code")).toContain("A person must type the spare code in a terminal on the computer that keeps this workspace. That is not the case here: stdin is not a terminal. Nothing changed.");
  const code = codes[0]!;
  for (const args of [["ada", "--spare-code", code], ["ada", "--spare-code", ...code.split("-")], ["ada", `--spare-code=${code}`]]) expect(run(...args)).toContain(words.codeOnCommandLine);
  expect(run("ada", "--spare-code", "--as-user", "bob")).toContain("Use one method of proving your session.");
  expect(run("ada", "bob")).toContain("too many arguments");
  expect([usersConfigPath(root), ownerFactorPath(account)].map(path => readFileSync(path, "utf8"))).toEqual(before);
}, 120_000);
