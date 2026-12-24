/**
 * The way out that an owner typed in Settings, for people who start AMC without a shell: the signed file
 * .amc/studio/network.yaml, and beside it the certificates that it names by their SHA-256. A name in the shell counts
 * first. A file that does not fit its signature is not used. No name and no password of a proxy ever stands here.
 */
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { captureRawConfigPairForAsync, verifyRawConfigSignature } from "../config/configSignaturePair.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { SettingsError } from "../settings/settingsStore.js";
import { getMode } from "../mode/mode.js";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { agentMarker } from "../vault/operatorContext.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { certificatesIn, plainName } from "./certificates.js";
import { proxyHasPassword, readCompanyNetwork, shownProxy } from "./companyNetwork.js";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const fileSchema = z.strictObject({ networkVersion: z.literal(1), proxy: z.string().max(512).nullable(), direct: z.array(z.string().max(255)).max(100), certificate: sha256.nullable() });
export type NetworkSettings = Omit<z.infer<typeof fileSchema>, "networkVersion">;

const EMPTY: NetworkSettings = { proxy: null, direct: [], certificate: null };
export const NETWORK_FILE = ".amc/studio/network.yaml";
const pathOf = (workspace: string): string => join(workspace, NETWORK_FILE);
const certificatePath = (workspace: string, digest: string): string => join(workspace, ".amc", "studio", `company-${digest}.pem`);

export interface SavedNetwork {
  readonly settings: NetworkSettings;
  /** Goes back with a change, so that AMC knows what the owner looked at. */
  readonly seen: string | null;
  /** Why AMC does not use the file, or its certificates. */
  readonly problem: string | null;
}

export function readSavedNetwork(workspace: string): SavedNetwork {
  const file = pathOf(workspace);
  if (!existsSync(file)) return { settings: EMPTY, seen: null, problem: null };
  let seen: string | null = null;
  try {
    const bytes = readFileSync(file);
    seen = sha256Hex(bytes);
    const signed = JSON.parse(readFileSync(`${file}.sig`, "utf8")) as { digestSha256?: unknown; signature?: unknown };
    if (signed.digestSha256 !== seen || !verifyRawConfigSignature(workspace, seen, String(signed.signature))) throw new Error("signature");
    const { proxy, direct, certificate } = fileSchema.parse(YAML.parse(bytes.toString("utf8")));
    if (certificate === null || sha256Hex(savedCertificate(workspace, certificate) ?? "") === certificate) return { settings: { proxy, direct, certificate }, seen, problem: null };
    return { settings: { proxy, direct, certificate: null }, seen, problem: "The certificate file is not the one that an owner saved, so AMC does not use it. Choose it again." };
  } catch { return { settings: EMPTY, seen, problem: `The signature of ${NETWORK_FILE} does not fit, so AMC does not use it. Save the settings again.` }; }
}

function savedCertificate(workspace: string, digest: string): string | null {
  try { return readFileSync(certificatePath(workspace, digest), "utf8"); } catch { return null; }
}

/** Whose certificates they are, for the page. */
export function certificateNames(workspace: string, digest: string | null): string[] {
  const { certificates } = certificatesIn(digest === null ? "" : savedCertificate(workspace, digest) ?? "");
  return certificates.map((one) => plainName(new X509Certificate(one).toLegacyObject().subject));
}

/** Says in the environment of Studio which of these names came from the signed file and not from a shell. */
const FROM_FILE = "AMC_NETWORK_FROM_SETTINGS";
const PROXY_KEYS = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY"];

/** What the shell itself named, without what the file added. */
export function shellNetwork(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const added = env[FROM_FILE]?.split(" ").filter(Boolean) ?? [];
  const names = [FROM_FILE, ...(added.includes("proxy") ? PROXY_KEYS : []), ...(added.includes("certificate") ? ["NODE_EXTRA_CA_CERTS"] : [])];
  return added.length === 0 ? env : { ...env, ...Object.fromEntries(names.map((name) => [name, undefined])) };
}
export const proxyFromSettings = (env: NodeJS.ProcessEnv): boolean => env[FROM_FILE]?.split(" ").includes("proxy") === true;

/** The environment of Studio: what the shell names, and what the file adds where the shell names nothing. */
export function withSavedNetwork(env: NodeJS.ProcessEnv, workspace: string, { proxy, direct, certificate }: NetworkSettings = readSavedNetwork(workspace).settings): NodeJS.ProcessEnv {
  const shell = shellNetwork(env), { from } = readCompanyNetwork(shell);
  const typed = proxy !== null && from === null, trusts = certificate !== null && !shell.NODE_EXTRA_CA_CERTS?.trim();
  if (!typed && !trusts) return shell;
  return { ...shell, [FROM_FILE]: [typed && "proxy", trusts && "certificate"].filter(Boolean).join(" "),
    ...(typed ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: undefined, http_proxy: undefined, ...(direct.length > 0 ? { NO_PROXY: direct.join(","), no_proxy: undefined } : {}) } : {}),
    ...(trusts ? { NODE_EXTRA_CA_CERTS: certificatePath(workspace, certificate) } : {}) };
}

/** Studio runs already: its next programs get the certificates that are saved now. False: the shell names others, and those count. */
export function nameSavedCertificate(workspace: string): boolean {
  const { certificate } = readSavedNetwork(workspace).settings;
  if (shellNetwork(process.env).NODE_EXTRA_CA_CERTS?.trim()) return false;
  if (certificate === null) delete process.env.NODE_EXTRA_CA_CERTS;
  else process.env.NODE_EXTRA_CA_CERTS = certificatePath(workspace, certificate);
  process.env[FROM_FILE] = [proxyFromSettings(process.env) && "proxy", certificate !== null && "certificate"].filter(Boolean).join(" ");
  return true;
}

const refused = (message: string): SettingsError => new SettingsError("VALUE_REFUSED", 400, message);

/** What a person typed, as AMC keeps it. Throws the sentence that says what is wrong. */
export function typedProxy(value: string): string | null {
  const typed = value.trim();
  if (typed === "") return null;
  if (proxyHasPassword({ HTTPS_PROXY: typed })) throw refused("Leave the name and the password out. AMC does not store them. Put them into HTTPS_PROXY in your shell.");
  const { proxy, problem } = readCompanyNetwork({ HTTPS_PROXY: typed, AMC_PROXY_PORT: process.env.AMC_PROXY_PORT });
  if (problem !== null) throw refused(problem.replace("HTTPS_PROXY", "This field"));
  if (proxy === null) throw refused("This is an address of AMC itself. Type the address of your company's proxy.");
  return new URL(proxy).origin;
}

export function typedDirect(value: string): string[] {
  const names = [...new Set(value.split(/[\s,]+/).filter(Boolean))], wrong = names.find((name) => !/^[\w.*:[\]-]{1,255}$/.test(name) || name === "*");
  if (wrong !== undefined || names.length > 100) throw refused("Type up to 100 addresses without http://, one on each line, for example intranet.example.org.");
  return names;
}

export function typedCertificates(text: string): string[] {
  const { certificates, problem } = certificatesIn(text);
  if (problem !== null) throw refused(problem);
  return certificates;
}

export interface NetworkChange {
  readonly workspace: string;
  readonly owner: { readonly userId: string; readonly username: string };
  /** Throws when the owner is no longer signed in. */
  readonly checkOwner: () => void;
  readonly proxy: string | null;
  readonly direct: readonly string[];
  /** The certificates of a new file. Undefined keeps the ones that are there, null takes them out. */
  readonly certificates?: readonly string[] | null;
  readonly seen: string | null;
}

/** Signs what an owner typed. A signed row says who, when, the host of the proxy and the SHA-256 of the certificates. */
export async function saveNetwork({ workspace, owner, checkOwner, proxy, direct, certificates, seen }: NetworkChange): Promise<void> {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new SettingsError("AGENT_PROCESS", 403, "An AI started this AMC, so AMC does not change the way out. Start AMC yourself and try again.");
  if (process.env.AMC_NO_SIGN === "1") throw new SettingsError("NO_SIGNING", 409, "AMC runs without signing here, so it changes no setting of the workspace.");
  const now = readSavedNetwork(workspace);
  if (now.seen !== seen) throw new SettingsError("SETTINGS_CHANGED", 409, "Somebody changed these settings while you read them. Look at them again.");
  const text = certificates?.length ? `${certificates.join("\n")}\n` : null;
  const certificate = certificates === undefined ? now.settings.certificate : text === null ? null : sha256Hex(text);
  let noted = false;
  try {
    ensureDir(join(workspace, ".amc", "studio"));
    // The name holds the digest, so the file that counts now stays as it is until the new settings are signed.
    if (text !== null && certificate !== null) writeFileAtomic(certificatePath(workspace, certificate), text, 0o644);
    const bytes = Buffer.from(YAML.stringify({ networkVersion: 1, proxy, direct: [...direct], certificate } satisfies z.infer<typeof fileSchema>));
    const payload = { ownerUserId: owner.userId, username: owner.username, through: "browser", file: NETWORK_FILE, previousDigest: now.seen,
      proxy: proxy === null ? null : shownProxy(proxy), direct: direct.length, certificateSha256: certificate };
    const prepared = await captureRawConfigPairForAsync(workspace, pathOf(workspace), bytes, { beforePublish: checkOwner }).prepare();
    checkOwner();
    // Whoever holds such a certificate can read what AMC sends, so a new one is a weighty change.
    appendOpsAuditEvent({ workspace, auditType: "SETTINGS_CHANGED", severity: certificate !== null && certificate !== now.settings.certificate ? "HIGH" : "MEDIUM", payload });
    noted = true;
    prepared.publish();
  } catch (error) {
    if (noted) appendOpsAuditEvent({ workspace, auditType: "SETTINGS_NOT_CHANGED", severity: "HIGH", payload: { file: NETWORK_FILE, previousDigest: now.seen } });
    if (error instanceof SettingsError) throw error;
    if (isVaultLockedError(error)) throw new SettingsError("VAULT_LOCKED", 423, "The key store of AMC is locked, so AMC cannot sign the change. Unlock it, then try again.", { cause: error });
    throw new SettingsError("NOT_SAVED", 409, "AMC could not save this. Nothing changed.", { cause: error });
  }
}
