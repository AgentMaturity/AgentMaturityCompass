/**
 * HP-26: the signed hosts configuration, `.amc/hosts.yaml`. It names the external ACP agents ("delegates") AMC may start
 * as a client, how each is launched, which client capabilities AMC offers it, its limits, and the cross-vendor review
 * rule. A person edits the file and runs `amc acp sign-hosts`, which reviews each delegate's program (the same pin the
 * MCP server review uses: a hashed executable and script, or an acknowledged launcher AMC cannot pin), writes the pins
 * into the file and signs it with the workspace's config key. Loading verifies and parses one read of the bytes.
 *
 * Nothing here starts a process. Without the file, or with a file that does not verify, no delegate exists.
 */
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import YAML from "yaml";
import { z } from "zod";
import { captureRawConfigPairForAsync, verifyRawConfigSignature, type ConfigSignaturePairOptions } from "../../config/configSignaturePair.js";
import { networkNames, proxyHasPassword } from "../../net/companyNetwork.js";
import { mcpExecutablePinSchema, reviewMcpExecutable, McpExecutableRefused, type McpExecutablePin } from "../../mcp/mcpExecutablePin.js";
import { assertOwnerMode } from "../../mode/mode.js";
import { admitFolderContent, FOLDER_NOT_TRUSTED_WORDS } from "../../security/workspaceTrust.js";
import { ACTION_CLASSES } from "../../governor/actionCatalog.js";
import type { ActionClass } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";
import { commandEnv, PROVIDER_KEY_ENV_NAMES } from "../../utils/providerKeys.js";
import { openAuditLog } from "./auditLog.js";

const plainText = (max: number) => z.string().min(1).max(max).refine(value => !/[\u0000-\u001f\u007f]/.test(value), "control characters are not allowed");
const forbiddenEnv = (name: string): boolean => /^AMC_/i.test(name) || (PROVIDER_KEY_ENV_NAMES as readonly string[]).includes(name);

const delegateSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  // An absolute path, or a bare program name found on PATH. Script arguments should be absolute paths too: a relative
  // one is resolved in the delegate's working directory, which is a fresh scratch folder, and then refuses as changed.
  command: plainText(4096).refine(value => isAbsolute(value) || !/[\\/]/.test(value), "command must be an absolute path or a bare program name"),
  args: z.array(z.string().max(4096).refine(value => !value.includes("\0"), "NUL is not allowed")).max(64).default([]),
  // Extra environment for the program. AMC credentials and provider keys are never passed, whatever this says.
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), z.string().max(4096))
    .refine(env => !Object.keys(env).some(forbiddenEnv), "env may not set AMC_* variables or provider API keys").default({}),
  // The vendor family of the model behind this agent, as the reviewer of this file declares it (for cross-vendor review).
  vendor: z.string().regex(/^[a-z0-9-]{1,32}$/).optional(),
  // A workspace-relative folder the agent works in. Absent: a fresh scratch folder outside the workspace, removed after.
  workingDirectory: plainText(4096).refine(value => !isAbsolute(value), "workingDirectory must be relative to the workspace").optional(),
  // Client capabilities AMC offers the agent. Off unless set; when on, each request runs through AMC's governed tools.
  capabilities: z.strictObject({ readTextFile: z.boolean().default(false), writeTextFile: z.boolean().default(false),
    terminal: z.boolean().default(false) }).default({ readTextFile: false, writeTextFile: false, terminal: false }),
  limits: z.strictObject({ wallClockMs: z.number().int().min(1_000).max(3_600_000).default(600_000),
    maxOutputBytes: z.number().int().min(1_024).max(1_048_576).default(65_536) }).default({ wallClockMs: 600_000, maxOutputBytes: 65_536 }),
  // Written by `amc acp sign-hosts`; a delegate without one is refused at launch.
  executablePin: mcpExecutablePinSchema.optional()
});

const hostsSchema = z.strictObject({
  hosts: z.strictObject({
    version: z.literal(1),
    delegates: z.array(delegateSchema).max(32).default([]),
    review: z.strictObject({
      // Review steps and action classes for which a review must come from another vendor (src/eval/crossVendorReview.ts).
      crossVendor: z.strictObject({
        // "suite-judge": the suite evaluator's judge runs on the attempt's own route, so naming it keeps that judge from running.
        steps: z.array(z.enum(["final-output", "diff", "suite-judge"])).max(8).default([]),
        actionClasses: z.array(z.enum(ACTION_CLASSES as [ActionClass, ...ActionClass[]])).max(16).default([])
      }).optional()
    }).optional()
  }).superRefine((hosts, ctx) => {
    const ids = hosts.delegates.map(delegate => delegate.id);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["delegates"], message: "delegate ids must be unique" });
  })
});

type HostsConfig = z.infer<typeof hostsSchema>;
export type HostsDelegate = HostsConfig["hosts"]["delegates"][number];
export type CrossVendorRule = NonNullable<NonNullable<HostsConfig["hosts"]["review"]>["crossVendor"]>;

export type LoadedHosts =
  | { readonly ok: true; readonly config: HostsConfig; readonly digest: string; readonly path: string }
  | { readonly ok: false; readonly reason: string; readonly path: string };

export function hostsConfigPath(workspace: string): string {
  return join(workspace, ".amc", "hosts.yaml");
}

const signatureFileSchema = z.object({ digestSha256: z.string().length(64), signature: z.string().min(1) }).passthrough();

export function parseHosts(bytes: Buffer): HostsConfig {
  return hostsSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown);
}

/**
 * One read of the file and its signature; the bytes verified are the bytes parsed.
 * lane-hosts: seam needed. The file is signed with the workspace's own config key, and the machine-side folder trust
 * record binds the key set, tools policy and presets, not this file's digest, so a repository can ship its own signed
 * hosts file. Every delegation still needs a person (an approval, or the person running the command) and a program that
 * matches its pin; binding this digest in the trust record or the tools policy needs a change there.
 */
export function loadVerifiedHosts(workspace: string): LoadedHosts {
  const path = hostsConfigPath(workspace);
  const refuse = (reason: string): LoadedHosts => ({ ok: false, reason, path });
  // HP-19: a folder nobody trusted on this machine does not get its hosts file loaded, like its project MCP servers.
  // Every reader then sees no file: no delegate starts, and no cross-vendor rule can turn a suite judge into not-run.
  if (!admitFolderContent(workspace).loaded) return refuse(`.amc/hosts.yaml was ignored. ${FOLDER_NOT_TRUSTED_WORDS}`);
  let bytes: Buffer, sigBytes: Buffer;
  try { bytes = readFileSync(path); } catch { return refuse("there is no .amc/hosts.yaml, so no delegate is configured"); }
  try { sigBytes = readFileSync(`${path}.sig`); } catch { return refuse(".amc/hosts.yaml is not signed; review and sign it with: amc acp sign-hosts"); }
  const digest = sha256Hex(bytes);
  try {
    const sig = signatureFileSchema.parse(JSON.parse(sigBytes.toString("utf8")) as unknown);
    if (sig.digestSha256 !== digest) return refuse(".amc/hosts.yaml changed after it was signed; review and sign it again with: amc acp sign-hosts");
    if (!verifyRawConfigSignature(workspace, digest, sig.signature)) return refuse("the signature on .amc/hosts.yaml does not verify with this workspace's keys");
  } catch { return refuse("the signature file for .amc/hosts.yaml cannot be read"); }
  try { return { ok: true, config: parseHosts(bytes), digest, path }; }
  catch (error) { return refuse(`.amc/hosts.yaml is not valid: ${error instanceof z.ZodError ? error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ") : String(error)}`); }
}

const namesProxy = (delegate: HostsDelegate): boolean => Object.keys(delegate.env).some(name => /^(?:https?|all)_proxy$/i.test(name));
/** A helper has a way out of its own, so it gets the proxy too, but never a password in it: its output goes back to an AI. */
export function helperNetworkRefusal(delegate: HostsDelegate): string | null {
  return !proxyHasPassword(process.env) || namesProxy(delegate) ? null
    : "Your proxy wants a password, and AMC does not hand it to another program. An owner can name a proxy for this helper in .amc/hosts.yaml.";
}

/** The program's environment: the shells' allow-list, the names of the network and the signed extras. Never AMC secrets or provider keys. */
function delegateEnv(delegate: HostsDelegate): Record<string, string> {
  return { ...commandEnv(process.env), ...(proxyHasPassword(process.env) || namesProxy(delegate) ? {} : networkNames(process.env)), ...Object.fromEntries(Object.entries(delegate.env).filter(([name]) => !forbiddenEnv(name))) };
}

/** The launch the pin is taken over. `cwd` is where relative paths resolve; review uses the system temporary folder. */
export function delegateLaunch(delegate: HostsDelegate, cwd: string) {
  return { command: delegate.command, args: [...delegate.args], cwd, env: delegateEnv(delegate) };
}

/** How a person reads a pin. */
export function pinLabel(pin: McpExecutablePin | undefined): string {
  if (pin === undefined) return "not reviewed";
  return pin.kind === "files" ? `pinned ${pin.executable.path} sha256:${pin.executable.sha256.slice(0, 12)}${pin.script ? ` with script ${pin.script.path}` : ""}`
    : `not pinnable (${pin.launcher}); acknowledged`;
}

export interface HostsReviewLine { readonly id: string; readonly command: string; readonly args: readonly string[]; readonly pin: string; readonly vendor: string | null }

/**
 * Review every delegate's program, write the pins into the file (comments kept), and sign the result. A launcher AMC
 * cannot pin (npx, uvx, a shell, an interpreter without a script) is refused unless `allowUnpinned` acknowledges it.
 */
export async function signHostsConfig(workspace: string, allowUnpinned: boolean): Promise<{ path: string; digest: string; lines: HostsReviewLine[] }> {
  assertOwnerMode(workspace, "acp sign-hosts");
  const path = hostsConfigPath(workspace);
  let raw: Buffer;
  try { raw = readFileSync(path); } catch { throw new Error(`there is no ${path}; write it first (see docs/ACP_DELEGATES.md), then run amc acp sign-hosts`); }
  const config = parseHosts(raw);
  const document = YAML.parseDocument(raw.toString("utf8"));
  const lines: HostsReviewLine[] = [];
  for (const [index, delegate] of config.hosts.delegates.entries()) {
    let pin: McpExecutablePin;
    try { pin = reviewMcpExecutable(delegateLaunch(delegate, tmpdir()), allowUnpinned); }
    catch (error) {
      if (error instanceof McpExecutableRefused && error.code === "mcp-executable-unpinned") {
        throw new Error(`delegate ${delegate.id}: its program is started through a launcher that can load code AMC cannot pin. To accept that, run amc acp sign-hosts --allow-unpinned.`);
      }
      throw new Error(`delegate ${delegate.id}: AMC could not read and hash its program; check that the command and any script argument are absolute paths to existing files.`);
    }
    document.setIn(["hosts", "delegates", index, "executablePin"], pin);
    lines.push({ id: delegate.id, command: delegate.command, args: delegate.args, pin: pinLabel(pin), vendor: delegate.vendor ?? null });
  }
  return { path, digest: await publishHosts(workspace, Buffer.from(document.toString(), "utf8"), lines), lines };
}

/** Signs these bytes as the hosts file and writes the event. The pins in them were taken by the caller's review. */
export async function publishHosts(workspace: string, bytes: Buffer, lines: readonly Pick<HostsReviewLine, "id" | "pin">[], options: ConfigSignaturePairOptions = {}): Promise<string> {
  parseHosts(bytes); // never sign bytes that do not parse
  const pair = captureRawConfigPairForAsync(workspace, hostsConfigPath(workspace), bytes, options);
  const prepared = await pair.prepare();
  prepared.publish();
  prepared.assertCurrent();
  const log = openAuditLog(workspace, "amc-acp-hosts");
  try { log.append({ auditType: "ACP_HOSTS_SIGNED", digest: pair.digestSha256, delegates: lines.map(line => ({ id: line.id, pin: line.pin })) }); }
  finally { log.close(); }
  return pair.digestSha256;
}
