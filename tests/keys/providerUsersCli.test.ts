// Requires root's current normal build; only owned SDK transport and the actual password prompt are replaced.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import YAML from "yaml";
import { afterEach, expect, test, vi } from "vitest";
import { authenticateUser, listUsers, usersConfigPath, usersConfigSigPath, verifyUsersConfigSignature } from "../../src/auth/authApi.js";
import { initWorkspace } from "../../src/workspace.js";
import { verifyCanonical } from "../../src/keys/algorithmPolicy.js";
import { boundProviderKey } from "../../src/keys/keyset.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { AWS_ARN, fakeKey, publicPem } from "./providerFakes.js";
import { spawnOwnedNode } from "../helpers/ownedNodeGroup.js";

const roots: Array<{ root: string; workspace: string }> = [], PASS = "actual-users-cli-owner-passphrase", PASSWORD = "owned-cli-users-password";
afterEach(() => { for (const f of roots.splice(0)) { lockVault(f.workspace); rmSync(f.root, { recursive: true, force: true }); } vi.unstubAllEnvs(); });

test.skipIf(process.platform === "win32")("real user init/add/role-set/revoke/verify CLI awaits owner-bound provider while passwords authenticate", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-provider-users-cli-")), workspace = join(root, "workspace"); roots.push({ root, workspace });
  vi.stubEnv("AMC_HOME", join(root, "home")); vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS); vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const key = fakeKey("p256"), id = AWS_ARN("users-cli-" + root.split("/").at(-1)), pub = publicPem(key);
  const config = YAML.parse(readFileSync(join(workspace, ".amc", "amc.config.yaml"), "utf8"));
  config.keys = { refs: { "config-signature": { provider: "aws-kms", id } } };
  const candidate = join(root, "candidate.yaml"), material = join(root, "transport-key.json"), requests = join(root, "requests.jsonl");
  writeFileSync(candidate, YAML.stringify(config)); writeFileSync(requests, "");
  writeFileSync(material, JSON.stringify({ id, publicKeyPem: pub, privateKeyPem: key.privateKey.export({ format: "pem", type: "pkcs8" }).toString() }), { mode: 0o600 });
  const actual = pathToFileURL(resolve("dist/keys/providers/awsKms.js")).href, purpose = pathToFileURL(resolve("dist/keys/purposeProviders.js")).href;
  const cli = pathToFileURL(resolve("dist/cli.js")).href, bridge = pathToFileURL(resolve("dist/keys/providerBridge.js")).href;
  const replacement = join(root, "provider-boundary.mjs"), prompt = join(root, "password-prompt.mjs"), loader = join(root, "provider-loader.mjs");
  const denyBridge = join(root, "deny-sync-provider-bridge.mjs");
  writeFileSync(denyBridge, 'export function callProviderSync() { throw new Error("owned users CLI refuses synchronous provider bridge invocation"); }\nexport const answerBridgeRequest = callProviderSync;\n');
  writeFileSync(prompt, `export default { prompt: async () => ({ password: process.env.P208_USERS_PASSWORD }) };\n`);
  writeFileSync(replacement, `import { readFileSync, appendFileSync } from "node:fs";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { awsKmsProvider as actual } from ${JSON.stringify(actual)};
const material = JSON.parse(readFileSync(process.env.P208_USERS_TRANSPORT_KEY, "utf8"));
const privateKey = createPrivateKey(material.privateKeyPem), publicKey = createPublicKey(material.publicKeyPem);
export function awsKmsProvider() { return actual(async (operation, input) => {
  appendFileSync(process.env.P208_USERS_REQUESTS, JSON.stringify({operation, keyId: input.KeyId, size: input.Message?.length}) + "\\n");
  if (input.KeyId !== material.id) throw new Error("owned users CLI key mismatch");
  if (operation === "GetPublicKey") return {KeyId:input.KeyId,PublicKey:publicKey.export({format:"der",type:"spki"}),KeyUsage:"SIGN_VERIFY",KeySpec:"ECC_NIST_P256",SigningAlgorithms:["ECDSA_SHA_256"]};
  if (operation === "DescribeKey") return {KeyMetadata:{KeyId:input.KeyId,KeyState:"Enabled",Origin:"AWS_KMS"}};
  if (operation === "Sign") return {Signature:sign("sha256",input.Message,privateKey)};
  throw new Error("owned users CLI operation unsupported");
}); }
`);
  writeFileSync(loader, `import { pathToFileURL } from "node:url";
export async function resolve(specifier, context, nextResolve) {
  if (["@aws-sdk/", "@google-cloud/", "@azure/", "pkcs11js", "agent-maturity-compass-key-provider-pkcs11"].some(prefix => specifier.startsWith(prefix))) throw new Error("owned users CLI refuses every real SDK/native import");
  if (specifier === "inquirer" && context.parentURL === ${JSON.stringify(cli)}) return {url:pathToFileURL(process.env.P208_USERS_PROMPT).href,shortCircuit:true};
  const found = await nextResolve(specifier, context);
  if (found.url === ${JSON.stringify(bridge)}) return {url: ${JSON.stringify(pathToFileURL(denyBridge).href)}, shortCircuit:true};
  if (context.parentURL === ${JSON.stringify(purpose)} && found.url === ${JSON.stringify(actual)}) return {url:pathToFileURL(process.env.P208_USERS_PROVIDER_BOUNDARY).href,shortCircuit:true};
  return found;
}
`);
  // The module may be imported by ordinary CLI startup; an actual call still fails before any real bridge or SDK.
  const denied = await spawnOwnedNode(["--input-type=module", "--eval", `import { callProviderSync } from ${JSON.stringify(bridge)}; callProviderSync();`],
    { cwd: workspace, env: { ...process.env, NODE_OPTIONS: `--experimental-loader=${pathToFileURL(loader).href}` } }).wait(10_000);
  expect(denied.code).toBe(1); expect(denied.stderr).toContain("owned users CLI refuses synchronous provider bridge invocation");
  expect(readFileSync(requests, "utf8")).toBe("");
  const run = async (...args: string[]) => {
    // NODE_OPTIONS also protects an accidentally reached synchronous grandchild; the owned process group is awaited.
    const owned = spawnOwnedNode([resolve("dist/cli.js"), ...args], { cwd: workspace, env: { ...process.env, NO_COLOR: "1",
      NODE_OPTIONS: `--experimental-loader=${pathToFileURL(loader).href}`, P208_USERS_PASSWORD: PASSWORD,
      P208_USERS_TRANSPORT_KEY: material, P208_USERS_REQUESTS: requests, P208_USERS_PROVIDER_BOUNDARY: replacement, P208_USERS_PROMPT: prompt } });
    const result = await owned.wait(30_000);
    expect(result.error).toBeUndefined(); expect(result.signal).toBeNull(); expect(result.code, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(PASSWORD); expect(result.stdout + result.stderr).not.toContain("passwordHash");
    return result;
  };
  const calls = () => readFileSync(requests, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.operation === "Sign");
  const assertPair = () => {
    const bytes = readFileSync(usersConfigPath(workspace)), sidecar = JSON.parse(readFileSync(usersConfigSigPath(workspace), "utf8"));
    expect(sidecar.digestSha256).toBe(sha256Hex(bytes));
    expect(verifyCanonical("ecdsa-p256-sha256", Buffer.from(sidecar.digestSha256, "hex"), pub, Buffer.from(sidecar.signature, "base64"))).toBe(true);
    expect(verifyUsersConfigSignature(workspace).valid).toBe(true);
  };
  await run("keys", "rotate", "--purpose", "config-signature", "--config-candidate", candidate);
  expect(boundProviderKey(workspace, "config-signature")!.binding.id).toBe(id);
  // LIVE-VAULT-06: a shell without a terminal hands the password over in a private file, never on argv or through a prompt.
  const passwordFile = join(root, "owner.pw"); writeFileSync(passwordFile, `${PASSWORD}\n`, { mode: 0o600 });
  let before = calls().length;
  await run("user", "init", "--username", "owner", "--password-file", passwordFile); assertPair(); expect(calls().length).toBe(before + 1);
  expect(authenticateUser({ workspace, username: "owner", password: PASSWORD }).ok).toBe(true);
  before = calls().length;
  await run("user", "add", "--username", "added", "--role", "APPROVER", "--password-file", passwordFile); assertPair(); expect(calls().length).toBe(before + 1);
  expect(authenticateUser({ workspace, username: "added", password: PASSWORD }).ok).toBe(true);
  before = calls().length;
  await run("user", "role", "set", "added", "--roles", "VIEWER"); assertPair(); expect(calls().length).toBe(before + 1);
  expect(listUsers(workspace).find(row => row.username === "added")?.roles).toEqual(["VIEWER"]);
  before = calls().length;
  await run("user", "revoke", "added", "--yes"); assertPair(); expect(calls().length).toBe(before + 1);
  expect(authenticateUser({ workspace, username: "added", password: PASSWORD }).ok).toBe(false);
  expect((await run("user", "verify")).stdout).toContain("Users signature valid:");
  expect(calls().slice(-4).every(row => row.keyId === id && row.size === 32)).toBe(true);
}, 150_000);
