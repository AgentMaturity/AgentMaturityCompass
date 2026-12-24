import { policyParser } from "../config/policyParser.js";
import { nativeSandboxPermitMatches, type NativeSandboxValidationPermit } from "../sandbox/nativeSandboxBinding.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { readFileSync, realpathSync } from "node:fs";
import { protectedPathReason } from "./protectedPaths.js";
import {
  BINARY_ARGUMENTS,
  COMMAND_ARGUMENTS,
  PATH_ARGUMENTS,
  URL_ARGUMENTS,
  checkedArgumentStrings
} from "./toolArgumentRoles.js";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import YAML from "yaml";
import { commandArgumentError, commandInputs, commitWords } from "./commandArguments.js";
import { ZodError } from "zod";
import { getSigningKey, signHexDigest } from "../crypto/keys.js";
import { controlNoteFields } from "../governor/controlNote.js";
import { verifyCurrentPurposeCredentialSignature } from "../keys/purposeCredentialSignature.js";
import { assertKeysetComplete } from "../keys/keyset.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { captureOrgFiles, captureOrgPairs, assertOrgPairsCurrent, orgPairBytes, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { assertPurposePublicationCurrent } from "../keys/purposePublication.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { assertOwnerMode } from "../mode/mode.js";
import { pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertStartingFile } from "../utils/startingFile.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { defaultToolsConfig, nativeBash, toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "./toolsSchema.js";
import { commandRulesCoverCommand, commandRuleWords, findDeniedCommand, readShellCommand, type CommandRule } from "../enforce/shellCommandJudge.js";
import { captureConfigSignatureAuthority } from "../keys/configSignatureAuthority.js";

interface SignedDigest {
  digestSha256: string;
  signature: string;
  signedTs: number;
  signer: "auditor";
}

interface VerifiedToolsConfigBytes {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  digestSha256: string | null;
  bytes: Buffer | null;
}

export interface VerifiedToolsConfigSnapshot {
  signatureValid: boolean;
  signatureExists: boolean;
  reason: string | null;
  digestSha256: string | null;
  config: ToolsConfig | null;
}

function globToRegex(glob: string, flags = ""): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "::GLOBSTAR::")
    .replace(/\*/g, "[^/]*")
    .replace(/::GLOBSTAR::/g, ".*");
  return new RegExp(`^${escaped}$`, flags);
}

export function toolsConfigPath(workspace: string): string {
  return join(workspace, ".amc", "tools.yaml");
}

export function toolsConfigSigPath(workspace: string): string {
  return `${toolsConfigPath(workspace)}.sig`;
}

export function loadToolsConfig(workspace: string, explicitPath?: string): ToolsConfig {
  const file = explicitPath ? resolve(workspace, explicitPath) : toolsConfigPath(workspace);
  if (!pathExists(file)) {
    throw new Error(`Tools config not found: ${file}`);
  }
  return toolsConfigSchema.parse(YAML.parse(readUtf8(file)) as unknown);
}

export function signToolsConfig(workspace: string, explicitPath?: string): string {
  const plan = captureToolsConfigPlan(workspace, undefined, { explicitPath });
  const signature = signHexDigest(plan.digest, getSigningKey(workspace, "config-signature"));
  return completeToolsConfigPlan(plan, signature).publish().sigPath;
}

function toolsSignatureBytes(digestSha256: string, signature: string): string {
  const payload: SignedDigest = { digestSha256, signature, signedTs: Date.now(), signer: "auditor" };
  return JSON.stringify(payload, null, 2);
}

function withToolsConfigLock<T>(file: string, operation: () => T): T {
  return withControlFileLock({ root: dirname(file), name: "tools-config", operation });
}
export interface ToolsConfigPairOptions {
  explicitPath?: string; onlyIfMissing?: boolean;
  beforePublish?: () => void; assertInputsCurrent?: () => void;
}


type ToolsConfigPair = { before: OrgPairsSnapshot; config: Buffer | null; signature: Buffer | null };
function readToolsConfigPair(file: string): ToolsConfigPair {
  const before = captureOrgPairs([file]);
  return { before, config: orgPairBytes(before, file), signature: orgPairBytes(before, `${file}.sig`) };
}
const equalToolsBytes = (a: Buffer | null, b: Buffer | null) => a === null ? b === null : b !== null && a.equals(b);
function captureToolsConfigPlan(workspace: string, replacement?: Uint8Array, options: ToolsConfigPairOptions = {}) {
  const file = options.explicitPath ? resolve(workspace, options.explicitPath) : toolsConfigPath(workspace);
  const copy = replacement === undefined ? undefined : Buffer.from(replacement), onlyIfMissing = options.onlyIfMissing === true;
  const assertInputsCurrent = options.assertInputsCurrent;
  // Every way to a signed list of tools comes through here, so each of them is the owner's.
  const beforePublish = (): void => { options.beforePublish?.(); assertOwnerMode(workspace, "tools sign"); };
  beforePublish();
  const previous = withToolsConfigLock(file, () => readToolsConfigPair(file));
  if (onlyIfMissing && previous.config !== null) throw new Error("tools config appeared while initializing; retry");
  const bytes = copy ?? previous.config;
  if (bytes === null) throw new Error(`Tools config not found: ${file}`);
  refuseInvalidDenyPatterns(toolsConfigSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown));
  const original = captureConfigSignatureAuthority(workspace, "tools config"); // No key initialization under the tools lock.
  const digest = sha256Hex(bytes);
  const beforeSign = () => { beforePublish(); assertInputsCurrent?.(); original.assertCurrent(); assertOrgPairsCurrent(previous.before); };
  beforeSign(); return { workspace, file, bytes, digest, replacement: copy !== undefined, previous, original, beforePublish, assertInputsCurrent, beforeSign };
}
function completeToolsConfigPlan(plan: ReturnType<typeof captureToolsConfigPlan>, signature: string, checkedCurrent?: () => void) {
  const { workspace, file, bytes, digest } = plan, sigPath = `${file}.sig`;
  let published: OrgPairsSnapshot | null = null;
  const assertSignatureCurrent = () => {
    plan.original.assertCurrent(); checkedCurrent?.();
    if (!verifyWithKey(Buffer.from(digest, "hex"), plan.original.publicKeyPem, Buffer.from(signature, "base64")))
      throw new Error("prepared tools signature does not match its original config authority");
  };
  assertSignatureCurrent();
  const assertCurrent = () => { plan.beforePublish(); assertSignatureCurrent(); assertOrgPairsCurrent(published ?? plan.previous.before); };
  const publishObserved = (recorded: (path: string) => void) => {
    let expected = plan.previous.before;
    const signatureBytes = Buffer.from(toolsSignatureBytes(digest, signature));
    const guard = () => { plan.beforePublish(); plan.assertInputsCurrent?.(); assertSignatureCurrent(); assertOrgPairsCurrent(expected); };
    const committed: string[] = []; let attemptedPath = plan.replacement ? file : sigPath;
    try {
      for (const member of plan.replacement ? [{ path: file, bytes }, { path: sigPath, bytes: signatureBytes }] : [{ path: sigPath, bytes: signatureBytes }]) {
        guard(); attemptedPath = member.path;
        writeFileAtomic(member.path, member.bytes, 0o644); committed.push(member.path);
        const own = captureOrgFiles([member.path]).members[0];
        if (own === undefined || own.mode !== 0o644 || own.bytes === null || !own.bytes.equals(member.bytes))
          throw new Error("published tools member differs from its actual prepared bytes");
        expected = { members: expected.members.map(old => old.path === member.path ? own : old) };
        recorded(member.path); guard();
      }
      published = expected; return { configPath: file, sigPath };
    } catch (cause) { throw new ToolsConfigPublicationError(Object.freeze([...committed]), attemptedPath, cause); }
  };
  return { bytes: Buffer.from(bytes), digestSha256: digest, assertCurrent, publish(recorded?: (path: string) => void) {
    if (recorded !== undefined) return withToolsConfigLock(file, () => publishObserved(recorded));
    return withToolsConfigLock(file, () => {
      plan.beforePublish(); plan.assertInputsCurrent?.(); assertSignatureCurrent();
      const signatureBytes = Buffer.from(toolsSignatureBytes(digest, signature));
      assertOrgPairsCurrent(plan.previous.before);
      const committed: string[] = []; let attemptedPath = plan.replacement ? file : sigPath;
      try {
        if (plan.replacement) { writeFileAtomic(file, bytes, 0o644); committed.push(file); }
        attemptedPath = sigPath; writeFileAtomic(sigPath, signatureBytes, 0o644); committed.push(sigPath);
        const observed = readToolsConfigPair(file), expectedBodyMode = plan.replacement ? 0o644 : plan.previous.before.members.find(row => row.path === file)?.mode;
        if (!equalToolsBytes(observed.config, bytes) || !equalToolsBytes(observed.signature, signatureBytes)
          || observed.before.members.find(row => row.path === file)?.mode !== expectedBodyMode
          || observed.before.members.find(row => row.path === sigPath)?.mode !== 0o644)
          throw new Error("published tools pair differs from its acknowledged prepared bytes");
        published = observed.before;
      } catch (cause) { throw new ToolsConfigPublicationError(Object.freeze([...committed]), attemptedPath, cause); }
      return { configPath: file, sigPath };
    });
  } };
}
export class ToolsConfigPublicationError extends Error {
  readonly code = "TOOLS_CONFIG_PARTIAL";
  constructor(readonly publishedPaths: readonly string[], readonly attemptedPath: string, cause: unknown) {
    super("tools pair publication is incomplete; earlier members remain committed", { cause }); this.name = "ToolsConfigPublicationError";
  }
}
export async function prepareToolsConfigPair(workspace: string, replacement?: Uint8Array, options: ToolsConfigPairOptions = {}) {
  const plan = captureToolsConfigPlan(workspace, replacement, options);
  const signed = await signWithPurposeKey(workspace, "config-signature", Buffer.from(plan.digest, "hex"), { beforeSign: plan.beforeSign });
  plan.beforeSign();
  return completeToolsConfigPlan(plan, signed.signature.toString("base64"), () => assertPurposePublicationCurrent(workspace, plan.original.captured, signed));
}
/** Existing private driver remains used by both maintained async entry points. */
async function publishToolsConfigAsync(workspace: string, file: string, replacement?: Buffer, onlyIfMissing = false,
  options: Omit<ToolsConfigPairOptions, "explicitPath" | "onlyIfMissing"> = {}): Promise<string> {
  const prepared = await prepareToolsConfigPair(workspace, replacement, { explicitPath: file, onlyIfMissing,
    beforePublish: options.beforePublish, assertInputsCurrent: options.assertInputsCurrent });
  return prepared.publish().sigPath;
}
export function signToolsConfigAsync(workspace: string, explicitPath?: string, options: Omit<ToolsConfigPairOptions, "explicitPath" | "onlyIfMissing"> = {}): Promise<string> {
  const file = explicitPath ? resolve(workspace, explicitPath) : toolsConfigPath(workspace);
  return publishToolsConfigAsync(workspace, file, undefined, false, options);
}

function verifyToolsConfigBytes(workspace: string, explicitPath?: string, contained = false): VerifiedToolsConfigBytes {
  const path = explicitPath ? resolve(workspace, explicitPath) : toolsConfigPath(workspace);
  const sigPath = `${path}.sig`;
  if (!pathExists(path)) {
    return {
      valid: false,
      signatureExists: contained && pathExists(sigPath),
      reason: "tools config missing",
      digestSha256: null,
      bytes: null
    };
  }
  if (!pathExists(sigPath)) {
    return {
      valid: false,
      signatureExists: false,
      reason: "tools config signature missing",
      digestSha256: null,
      bytes: null
    };
  }
  try {
    const pair = contained ? captureOrgFiles([path, sigPath], workspace) : null;
    const bytes = pair ? orgPairBytes(pair, path) : readFileSync(path);
    const signature = pair ? orgPairBytes(pair, sigPath)?.toString("utf8") : readUtf8(sigPath);
    if (bytes === null || signature === undefined) throw new Error("tools config pair changed while it was read");
    const sig = JSON.parse(signature) as SignedDigest;
    const digest = sha256Hex(bytes);
    if (digest !== sig.digestSha256) {
      return {
        valid: false,
        signatureExists: true,
        reason: "digest mismatch",
        digestSha256: digest,
        bytes: null
      };
    }
    assertKeysetComplete(workspace);
    const valid = verifyCurrentPurposeCredentialSignature(workspace, "config-signature", Buffer.from(digest, "hex"), Buffer.from(sig.signature, "base64"));
    return {
      valid,
      signatureExists: true,
      reason: valid ? null : "signature verification failed",
      digestSha256: digest,
      bytes: valid ? bytes : null
    };
  } catch (error) {
    // The reason reaches model-visible denials and API responses: a file error is named by its class, never its path.
    const code = (error as NodeJS.ErrnoException).code;
    return {
      valid: false,
      signatureExists: true,
      reason: typeof code === "string" ? `tools config unreadable (${code})`
        : /is a symlink/.test(String(error)) ? "tools config path refused (symlink)"
          : `invalid signature payload (${error instanceof Error ? error.name : "Error"})`,
      digestSha256: null,
      bytes: null
    };
  }
}

export function verifyToolsConfigSignature(workspace: string, explicitPath?: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
} {
  const path = explicitPath ? resolve(workspace, explicitPath) : toolsConfigPath(workspace);
  const sigPath = `${path}.sig`;
  const verification = verifyToolsConfigBytes(workspace, explicitPath);
  return {
    valid: verification.valid,
    signatureExists: verification.signatureExists,
    reason: verification.reason,
    path,
    sigPath
  };
}

/** A tools file a person must fix before it is signed; its message is shown as written. */
class ToolsPolicyIssue extends Error {}

/**
 * HP-16: a deny pattern that is not a valid regular expression is refused when the file is signed, naming it. A file
 * signed before this check still loads; its bash calls are refused until the pattern is fixed (see `argvAllowed`).
 */
function refuseInvalidDenyPatterns(config: ToolsConfig): void {
  for (const tool of config.tools.allowedTools) {
    for (const pattern of tool.deny?.argvRegexDenylist ?? []) {
      try { new RegExp(pattern, "i"); } catch {
        throw new ToolsPolicyIssue(`tool ${tool.name}: deny pattern "${pattern}" is not a valid regular expression`);
      }
    }
  }
}

/**
 * HP-21: what a person wrote that disagrees with itself (a rule example its rule does not match, an allowed command that
 * is not one command, new rules without `version: 2` or 3, contentGuard without `version: 3`, a deny pattern that is not a
 * regular expression, a note on a tool entry that does not parse), or null.
 */
export function toolsSchemaIssue(error: unknown): string | null {
  if (error instanceof ToolsPolicyIssue) return error.message;
  const own = (path: readonly PropertyKey[]): boolean => ["ruleExamples", "commands", "exactCommands", "version", "contentGuard", "layer", "watch"].some(key => path.includes(key));
  if (!(error instanceof ZodError)) return null;
  const row = error.issues.find(issue => own(issue.path));
  if (row !== undefined) return row.message;
  // HL-05: a note that does not parse (reviewBy is not a calendar day, an empty why) is named by its field.
  for (const issue of error.issues) {
    const note = issue.path.find(key => typeof key === "string" && Object.hasOwn(controlNoteFields, key));
    if (note !== undefined) return `${String(note)} on a tool entry: ${issue.message}`;
  }
  return null;
}

const parseTools = policyParser(toolsConfigSchema);

export function loadVerifiedToolsConfigSnapshot(workspace: string, explicitPath?: string,
  options?: { readonly contained?: boolean }): VerifiedToolsConfigSnapshot {
  const verification = verifyToolsConfigBytes(workspace, explicitPath, options?.contained);
  if (!verification.valid || !verification.bytes) {
    return {
      signatureValid: false,
      signatureExists: verification.signatureExists,
      reason: verification.reason,
      digestSha256: verification.digestSha256,
      config: null
    };
  }
  try {
    return {
      signatureValid: true,
      signatureExists: true,
      reason: null,
      digestSha256: verification.digestSha256,
      config: parseTools(workspace, verification.bytes)
    };
  } catch (error) {
    const issue = toolsSchemaIssue(error);
    return {
      signatureValid: true,
      signatureExists: true,
      reason: issue === null ? "tools config schema invalid" : `tools config schema invalid: ${issue}`,
      digestSha256: verification.digestSha256,
      config: null
    };
  }
}

/** A caller that hands in a list decided what the file holds. Without one, this is a start, and the owner's file stays. */
function startingTools(workspace: string, config: ToolsConfig | undefined, onlyIfMissing = false): Buffer {
  const bytes = Buffer.from(YAML.stringify(toolsConfigSchema.parse(config ?? defaultToolsConfig())), "utf8");
  if (config === undefined && !onlyIfMissing) assertStartingFile(workspace, toolsConfigPath(workspace), bytes, "amc tools sign");
  return bytes;
}

export function initToolsConfig(workspace: string, config?: ToolsConfig): { configPath: string; sigPath: string } {
  assertOwnerMode(workspace, "tools init");
  const bytes = startingTools(workspace, config);
  const plan = captureToolsConfigPlan(workspace, bytes, { beforePublish() { assertOwnerMode(workspace, "tools init"); } });
  return completeToolsConfigPlan(plan, signHexDigest(plan.digest, getSigningKey(workspace, "config-signature"))).publish();
}
export async function initToolsConfigAsync(workspace: string, config?: ToolsConfig, opts: Omit<ToolsConfigPairOptions, "explicitPath"> = {}): Promise<{ configPath: string; sigPath: string }> {
  assertOwnerMode(workspace, "tools init");
  const bytes = startingTools(workspace, config, opts.onlyIfMissing), configPath = toolsConfigPath(workspace);
  const caller = opts.beforePublish, assertInputsCurrent = opts.assertInputsCurrent, onlyIfMissing = opts.onlyIfMissing === true;
  const sigPath = await publishToolsConfigAsync(workspace, configPath, bytes, onlyIfMissing, {
    beforePublish() { caller?.(); assertOwnerMode(workspace, "tools init"); }, assertInputsCurrent });
  return { configPath, sigPath };
}

export function listAllowedTools(workspace: string): ToolDefinition[] {
  return loadToolsConfig(workspace).tools.allowedTools;
}

export function findToolDefinition(config: ToolsConfig, toolName: string): ToolDefinition | null {
  return config.tools.allowedTools.find((tool) => tool.name === toolName) ?? null;
}

function normalizePattern(pattern: string): string {
  return pattern.replaceAll("\\", "/");
}

/**
 * Whether a path may be used under the allow and deny patterns, decided on the path as named AND on its real location
 * (the real path of its deepest existing ancestor plus the rest), with the workspace in real-path form on that side.
 * A name that passes but resolves, through a symlink anywhere on the way, to a protected or outside location or to one
 * the patterns refuse (a link to `.env`) is refused: the second check can only refuse more (HP-05 review H2).
 */
export function pathAllowedByPatterns(workspace: string, candidatePath: string, allow: string[] = [], deny: string[] = []):
  | { ok: true; resolvedPath: string; checkedPath: string; checkedRoot: string; reason?: never }
  | { ok: false; resolvedPath: string; reason: string; checkedPath?: never } {
  const resolvedPath = resolve(candidatePath);
  const named = locationRefusal(workspace, resolvedPath, allow, deny);
  if (named !== null) return { ok: false, reason: named, resolvedPath };
  let real: string, realRoot: string;
  try {
    real = physicalPathWithMissingSuffix(resolvedPath);
    realRoot = realpathSync.native(workspace);
  } catch {
    return { ok: false, reason: `path '${relative(workspace, resolvedPath) || "."}' could not be resolved to a real location`, resolvedPath };
  }
  const target = locationRefusal(realRoot, real, allow, deny);
  if (target !== null) return { ok: false, reason: `path '${relative(workspace, resolvedPath) || "."}' resolves to a location that is refused: ${target}`, resolvedPath };
  return { ok: true, resolvedPath, checkedPath: real, checkedRoot: realRoot };
}

function locationRefusal(workspace: string, resolvedPath: string, allow: string[], deny: string[]): string | null {
  // The floor, before any allow or deny list is consulted. Named and exported
  // now (see protectedPaths.ts) so it can be printed and audited, and still
  // unconditional: a config that omits it does not lower it.
  const protectedReason = protectedPathReason(workspace, resolvedPath);
  if (protectedReason !== null) return protectedReason;

  const relativePath = relative(workspace, resolvedPath);
  const rel = relativePath ? normalize(relativePath).replace(/\\/g, "/") : "";
  const relWithDot = rel ? (rel.startsWith(".") ? rel : `./${rel}`) : "./";

  if (allow.length > 0 && !allow.some((pattern) => globToRegex(normalizePattern(pattern)).test(relWithDot))) {
    return `path '${relWithDot}' not in allowlist`;
  }
  // Asked for the name with and without `./` in front, so a deny holds at the top of the workspace as it does in a folder.
  // Case-insensitive, so a deny holds against `.AMC` on a case-insensitive volume; it can only deny more.
  const names = rel ? [rel, `./${rel}`] : [relWithDot];
  if (deny.some((pattern) => names.some((name) => globToRegex(normalizePattern(pattern), "i").test(name)))) {
    return `path '${relWithDot}' blocked by denylist`;
  }
  return null;
}

export function hostAllowedForTool(tool: ToolDefinition, hostname: string): boolean {
  const host = hostname.toLowerCase();
  const list = tool.allow?.hostAllowlist ?? [];
  if ((tool.denyByDefault ?? false) || list.length > 0) {
    return list.some((entry) => {
      const normalized = entry.toLowerCase();
      return host === normalized || host.endsWith(`.${normalized}`);
    });
  }
  return true;
}

function binaryAllowedForTool(tool: ToolDefinition, binary: string): boolean {
  const allow = tool.allow?.binariesAllowlist ?? [];
  if (allow.length === 0) {
    return true;
  }
  return allow.includes(binary);
}

function argvAllowed(tool: ToolDefinition, argv: string[]): CommandVerdict {
  const joined = argv.join(" ");
  const denyRegex = tool.deny?.argvRegexDenylist ?? [];
  for (const pattern of denyRegex) {
    try {
      const re = new RegExp(pattern, "i");
      if (re.test(joined)) {
        return { ok: false, reason: `argv blocked by deny pattern: ${pattern}`, kind: "deny", pattern };
      }
    } catch {
      // A declared deny pattern that cannot be read has not been checked (HP-16): it refuses rather than being skipped.
      return { ok: false, reason: `deny pattern "${pattern}" in the signed tools config is not a valid regular expression; fix it and sign the file again (amc tools sign)`, kind: "invalid" };
    }
  }
  return { ok: true };
}

/**
 * HP-16: the native bash line judged command by command (`readShellCommand`: each simple command, and every command it
 * runs through an interpreter's -c, eval or a wrapper), on top of the raw-text check above, which stays, so this can
 * only refuse more. A deny pattern reads each word without its quotes unless the quoted part held a space or an
 * operator, the program by its base name and without leading assignments. `allow.commands` / `exactCommands`, when
 * listed, must cover every command found. Known inline-code argv can match an exact rule and still need approval.
 * Unknown argv cannot satisfy a command list.
 */
function nativeShellPlanVerdict(tool: ToolDefinition, command: unknown): CommandVerdict {
  const denies = tool.deny?.argvRegexDenylist ?? [], rules = shellCommandRules(tool);
  if (denies.length === 0 && rules === null) return { ok: true };
  // The reader below reads only a string, so a command of any other shape would pass these checks unread.
  if (typeof command !== "string") return { ok: false, reason: "command must be a string", kind: "required" };
  const reading = readShellCommand(command);
  for (const source of denies) {
    let pattern: RegExp;
    try { pattern = new RegExp(source, "i"); } catch { continue; } // refused above, by argvAllowed
    const hit = findDeniedCommand(pattern, reading);
    if (hit) return { ok: false, reason: `a command in this line is blocked by deny pattern: ${source}; ${agentText(hit.judged)}`, kind: "deny", pattern: source };
  }
  if (rules === null) return { ok: true };
  if (reading.plan.status === "invalid") {
    return { ok: false, reason: `AMC could not read this shell command (${reading.unread}), so it cannot check it against the allowed commands in the signed tools config`, kind: "allowed" };
  }
  const outside = reading.commands.find(found => !commandRulesCoverCommand(rules, found));
  return outside === undefined ? { ok: true }
    : { ok: false, reason: `a command in this line is not one of the allowed commands in the signed tools config; ${agentText(outside.words)}`, kind: "allowed" };
}

/** The agent's own words, shown apart from AMC's sentence: control characters and new lines removed, length capped. */
function agentText(words: readonly string[]): string {
  return `the agent's command, cleaned: ${JSON.stringify(cleanLabel(words.join(" ")))}`;
}

/** The tool's allowed-command rules, or null when it lists none (then nothing is limited by them). */
function shellCommandRules(tool: ToolDefinition): CommandRule[] | null {
  const prefix = tool.allow?.commands, exact = tool.allow?.exactCommands;
  if (prefix === undefined && exact === undefined) return null;
  const rules = (list: readonly string[] | undefined, isExact: boolean): CommandRule[] => (list ?? [])
    .map(commandRuleWords).filter((words): words is string[] => words !== null).map(words => ({ words, exact: isExact }));
  return [...rules(prefix, false), ...rules(exact, true)];
}

/**
 * The one pattern a working directory must match, for every tool.
 *
 * `./` + globstar is doing more than it looks like, and all of it was measured
 * rather than assumed:
 *
 *   cwd          allow          deny            result
 *   ../etc       "./"+globstar  none            denied  (outside the workspace)
 *   .git/hooks   "./"+globstar  none            denied  (leading dot never matches)
 *   src          "./"+globstar  none            allowed
 *
 * So there is deliberately NO deny list here: the allow pattern already keeps
 * out what one would name, and `.amc` is refused unconditionally inside
 * `pathAllowedByPatterns`. A bare globstar reads `../etc` as a match too, so
 * this pattern is not widened to one.
 */
const CWD_ALLOW_PATTERNS = ["./**"];

/**
 * Validate one call against the policy the tool DECLARED.
 *
 * Every check here runs because the tool's signed entry declares the
 * corresponding policy, never because of what the tool is called. That is the
 * whole point of the rewrite: name-keying made this function a policy about
 * four identifiers, and a capability under a fifth name went unchecked.
 *
 * FAIL CLOSED ON A DECLARED-BUT-UNCHECKABLE POLICY. If an entry declares a
 * path policy and the call names no path, the call is DENIED rather than
 * allowed. A declared policy that cannot be evaluated has not been satisfied,
 * and "we could not tell" is not a reason to proceed — it is the same rule the
 * egress guard applies to a network call with no parseable host.
 */
export function validateToolRequest(input: {
  workspace: string;
  tool: ToolDefinition;
  args: Record<string, unknown>;
  nativeSandboxPermit?: NativeSandboxValidationPermit;
  commandIntent?: boolean;
}): { ok: boolean; reason?: string } {
  const result = checkToolRequest(input);
  if (result.ok) return { ok: true };
  // An intent is visible outside the executor. Never quote arguments, paths or configured patterns.
  return { ok: false, reason: input.commandIntent ? (result.publicReason ?? "The command is outside the signed tool rules") : result.reason };
}

function checkToolRequest(input: Parameters<typeof validateToolRequest>[0]): {
  ok: boolean; reason?: string; publicReason?: string;
} {
  if (input.tool.nativeSandbox && !nativeSandboxPermitMatches(input.nativeSandboxPermit, input.workspace, input.tool, input.args)) {
    return { ok: false, reason: "nativeSandbox requires the bound native confined shell (Bubblewrap on Linux, Seatbelt on macOS); this caller cannot enforce it" };
  }
  // The invariant, first and for every tool. This replaces a branch that
  // applied a hardcoded glob list to `git.*` alone — protection three tools
  // happened to get because of how they were named.
  const cwdValue = input.args.cwd;
  // Only a string is checked below, so any other present value is refused rather than left for a caller to coerce.
  if (cwdValue !== undefined && cwdValue !== null && typeof cwdValue !== "string") {
    return { ok: false, reason: "working directory must be a string" };
  }
  if (typeof cwdValue === "string" && cwdValue.length > 0) {
    const cwdResult = pathAllowedByPatterns(
      input.workspace,
      resolve(input.workspace, cwdValue),
      CWD_ALLOW_PATTERNS,
      []
    );
    if (!cwdResult.ok) {
      return { ok: false, publicReason: "working directory not allowed", reason: `working directory not allowed: ${cwdResult.reason ?? cwdValue}` };
    }
  }

  const allowPaths = input.tool.allow?.paths ?? [];
  const denyPaths = input.tool.deny?.paths ?? [];
  if (allowPaths.length > 0 || denyPaths.length > 0) {
    const paths = checkedArgumentStrings(input.args, PATH_ARGUMENTS);
    if (!Array.isArray(paths)) return { ok: false, reason: paths.reason };
    if (paths.length === 0) {
      return { ok: false, reason: "path is required" };
    }
    for (const candidate of paths) {
      const pathResult = pathAllowedByPatterns(
        input.workspace,
        resolve(input.workspace, candidate),
        allowPaths,
        denyPaths
      );
      if (!pathResult.ok) {
        return { ok: false, reason: pathResult.reason };
      }
    }
  }

  const hostAllowlist = input.tool.allow?.hostAllowlist ?? [];
  if (hostAllowlist.length > 0 || input.tool.denyByDefault === true) {
    const urls = checkedArgumentStrings(input.args, URL_ARGUMENTS);
    if (!Array.isArray(urls)) return { ok: false, reason: urls.reason };
    if (urls.length === 0) {
      return { ok: false, reason: "url is required" };
    }
    for (const urlText of urls) {
      let host = "";
      try {
        host = new URL(urlText).hostname;
      } catch {
        return { ok: false, reason: "invalid url" };
      }
      if (!hostAllowedForTool(input.tool, host)) {
        return { ok: false, reason: `host not allowed by tool policy: ${host}` };
      }
    }
  }

  const verdict = commandVerdict(input.tool, input.args);
  if (!verdict.ok) return { ok: false, reason: verdict.reason, ...(verdict.kind === "binary" ? { publicReason: "binary not allowed" } : {}) };
  const reason = commandArgumentError(input.tool.name, input.args);
  return reason ? { ok: false, reason } : { ok: true };
}

/**
 * Why the command checks refuse a call, as a kind a report can count (HL-01): `required` (the call names no binary or
 * command as text: none at all, or one of another shape), `binary` (outside `binariesAllowlist`), `deny` (a deny pattern,
 * named), `invalid` (a deny pattern that is not a regular expression refuses every call), `allowed` (outside
 * `allow.commands`, or a line AMC cannot read).
 */
export type CommandVerdict = { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly kind: "required" | "binary" | "deny" | "invalid" | "allowed"; readonly pattern?: string };

/** The binary, deny-pattern and native bash command checks of `validateToolRequest`, in its order and with its reasons. */
export function commandVerdict(tool: ToolDefinition, args: Record<string, unknown>): CommandVerdict {
  const binaries = tool.allow?.binariesAllowlist ?? [];
  if (binaries.length > 0) {
    const named = checkedArgumentStrings(args, BINARY_ARGUMENTS);
    if (!Array.isArray(named)) return { ok: false, reason: named.reason, kind: "required" };
    if (named.length === 0) {
      return { ok: false, reason: "binary is required", kind: "required" };
    }
    for (const binary of named) {
      if (!binaryAllowedForTool(tool, binary)) {
        return { ok: false, reason: `binary not allowed: ${binary}`, kind: "binary" };
      }
    }
  }

  const denyPatterns = tool.deny?.argvRegexDenylist ?? [];
  if (denyPatterns.length > 0) {
    // Every string the call carries under a command-ish role, joined. A deny
    // pattern cares what the process is being asked to do, not whether the
    // caller spelled it as `argv: [...]` or `command: "..."`.
    const commit = tool.name === "git.commit" ? commandInputs["git.commit"].safeParse(args) : undefined;
    const commandText = commit?.success && commit.data.message !== undefined
      ? commitWords(commit.data, [])
      : checkedArgumentStrings(args, COMMAND_ARGUMENTS);
    if (!Array.isArray(commandText)) return { ok: false, reason: commandText.reason, kind: "required" };
    if (commandText.length === 0) {
      return { ok: false, reason: "a command is required", kind: "required" };
    }
    const argvCheck = argvAllowed(tool, commandText);
    if (!argvCheck.ok) return argvCheck;
    // Preserve existing denials and also check the text in execution order.
    // The generic roles drop empty words and collect argv before the binary.
    if (tool.name === "git.push" || tool.name === "git.commit" || tool.name === "git.status") {
      const git = commandInputs[tool.name].safeParse(args);
      if (git.success && git.data.args?.some(word => word === "")) {
        const exact = argvAllowed(tool, git.data.args);
        if (!exact.ok) return exact;
      }
    }
    if (tool.name === "process.spawn") {
      const spawn = commandInputs["process.spawn"].safeParse(args);
      if (spawn.success) {
        const exact = argvAllowed(tool, [spawn.data.binary, ...spawn.data.argv]);
        if (!exact.ok) return exact;
      }
    }
  }

  const command = args.command;
  if (!nativeBash(tool) || command === undefined || command === null) return { ok: true };
  return nativeShellPlanVerdict(tool, command);
}
