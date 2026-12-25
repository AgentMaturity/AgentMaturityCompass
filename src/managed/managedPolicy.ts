/**
 * HP-22: the organisation floor. A signed policy an administrator installs in a root-owned system folder, above every
 * workspace. A workspace verifies its own config against its own keys, so a person or agent who makes a new workspace
 * can sign anything into it; this file is the one place a floor comes from that the workspace does not hold.
 *
 * The folder's authority is file ownership (root only, never writable by group or others, no symbolic links), checked
 * on every read. The policy is also signed by a key the root-owned pin names, so it can travel through ordinary
 * channels and be checked before it is installed (`amc managed verify`), and its signers go into the evidence.
 *
 * Loading gives one of three states: `none` (no folder: today's behaviour, unchanged), `active`, or `refused` (the
 * folder is there but cannot be trusted or read; actions are blocked until it is fixed, reading still works).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { createPublicKey, sign } from "node:crypto";
import { z } from "zod";
import { esignSelectorSchema } from "../esign/esignSchemas.js";
import { isoTimeSchema } from "../contracts/v1/common.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { rootOwnedDirectories } from "../sandbox/rootOwnedPath.js";
import { boundedRead } from "../standard/externalEvidenceFiles.js";
import { KEY_SHAPED_SECRET_TYPES, lineFinder, secretRegions } from "../shield/redaction/redactSecrets.js";
import { ed25519KeyId, parseTrustJson, trustSignatureRowSchema } from "../trust/trustList.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { settingIdShape, storedValue } from "../settings/settingTypes.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { MANAGED_DIR, trustedOwner, writableByThisProcess } from "./managedPaths.js";

const MANAGED_POLICY_FILE = "managed-policy.json";
const MANAGED_ROOTS_FILE = "managed-roots.json";
const MANAGED_POLICY_VERSION = 1;
const MAX_BYTES = 1024 * 1024;
const DOMAIN_TAG = "AMC_MANAGED_POLICY_V1";
/** How far ahead of this machine's clock an issue time may be. Expiry has no tolerance. */
const MANAGED_CLOCK_SKEW_MS = 300_000;

/** The words every floor that rests on workspace-signed input carries, in the schema, `amc managed show` and the docs. */
export const HONEST_WORKSPACE_ONLY = "honest-workspace only";
const TRUST_TIERS = ["SELF_REPORTED", "ATTESTED", "OBSERVED", "OBSERVED_HARDENED"] as const;
const MANAGED_RETENTION_CLASSES = ["evidence_events", "payloads", "receipts", "logs"] as const;

const residencyTerm = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const residencyTerms = z.array(residencyTerm).min(1).max(128);
/** Same shape as a rule in the workspace's destination registry (src/residency/destinationRegistry.ts). */
const residencyRuleSchema = z.strictObject({ ruleId: residencyTerm, controlId: residencyTerm,
  appliesTo: z.strictObject({ dataClasses: residencyTerms, jurisdictions: residencyTerms }), allowedJurisdictions: residencyTerms, acceptsTransferBasis: z.boolean() });

const keyIdSchema = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex");
const classSchema = z.enum(ACTION_CLASSES as [string, ...string[]]);
/** A native tool name, `mcp:<serverId>/<name>`, or `toolhub:<name>` for any other declared tool. */
const toolKeySchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_.:/@-]+$/);
const originSchema = z.string().max(512).refine(value => {
  try { return new URL(value).origin === value; } catch { return false; }
}, "must be an origin such as https://api.anthropic.com (scheme, host, optional port; no path)");

/** Words of the organisation for everybody at the page. One line without marks that hide something or turn the direction of writing. */
const plainLine = (longest: number) => z.string().max(longest).regex(/^(?=.*\S)[^\p{Cc}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]+$/u,
  "must be one line of plain words, without control characters and without marks that hide something or turn the direction of writing");

/** The longest text of the organisation for every AI. It goes out with every chat, so each word of it costs something each time. */
const ORGANISATION_TEXT_LONGEST = 8_000;
/** Several lines, with the same care for marks that nobody sees: a person has to be able to read what the AI reads. */
const plainText = (longest: number) => z.string().max(longest).regex(/^(?=[^]*\S)[^\x00-\x08\x0b-\x1f\x7f-\x9f\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]+$/u,
  "must be plain words in one or more lines, without control characters and without marks that hide something or turn the direction of writing");

/** One tool server (MCP) of the organisation: by its address, or by the whole command that starts it. Never by the name that a workspace gives it. */
const mcpServerSchema = z.union([
  z.strictObject({ url: z.string().max(2_048).refine(value => {
    try { const { protocol, username, password, hash } = new URL(value); return ["https:", "http:"].includes(protocol) && username === "" && password === "" && hash === ""; } catch { return false; }
  }, "must be the whole address of a tool server, without a user name, a password or a part after #") }),
  // `env`: the names of the values that may go along to the program. A value can change what the program does.
  z.strictObject({ command: plainLine(4_096), args: z.array(z.string().max(4_096).regex(/^[^\0]*$/)).max(256).optional(), env: z.array(z.string().max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(64).optional() })
]);

const managedFloorSchema = z.strictObject({
  // Shown on the sign-in page too, so everybody who reaches it can read it. Always as text, never as a link.
  message: z.strictObject({ text: plainLine(500), contact: plainLine(200).optional() }).optional(),
  tools: z.strictObject({
    deny: z.array(toolKeySchema).max(512).optional(),
    allowOnly: z.array(toolKeySchema).max(512).optional(),
    shellEgress: z.boolean().optional(),
    // HP-22 phase 2: the only network hosts the native shell may reach; a workspace grant is kept only when listed here verbatim.
    shellEgressHosts: z.array(z.string().min(1).max(253).regex(/^[A-Za-z0-9.:[\]-]+$/)).max(256).optional()
  }).optional(),
  execute: z.strictObject({ denyClasses: z.array(classSchema).max(16).optional() }).optional(),
  approvals: z.strictObject({ requiredClasses: z.array(classSchema).max(16).optional() }).optional(),
  models: z.strictObject({
    allow: z.array(z.strictObject({
      provider: z.string().min(1).max(128),
      origins: z.array(originSchema).min(1).max(32),
      // HP-22 review L2: letters, digits, `. _ : @ -`, `/` and the `*` wildcard only.
      models: z.array(z.string().min(1).max(256).regex(/^[A-Za-z0-9._:@*\/-]+$/, "model patterns hold letters, digits, . _ : @ - / and * only")).min(1).max(128)
    })).max(64),
    // Review M4-2: path prefixes (after the upstream's base path) the gateway forwards without the model check, such as
    // model listing; the header check still applies. Default none.
    nonModelPaths: z.array(z.string().min(2).max(256).regex(/^\/[A-Za-z0-9._~\/-]+$/, "a path prefix such as /v1/models")).max(32).optional(),
    // Review M4-3: the gateway's forward proxy refuses model-provider hosts (the default) or every host.
    proxyTraffic: z.enum(["refuse-provider-hosts", "refuse-all"]).optional()
  }).optional(),
  // The highest level of thinking for every AI on this machine. The lower one of this and the workspace's own counts (src/llm/highestEffort.ts).
  thinking: z.strictObject({ highest: z.enum(["low", "medium", "high", "xhigh"]) }).optional(),
  shell: z.strictObject({ allowUnconfined: z.boolean() }).optional(),
  extensions: z.strictObject({ workspaceCommandHooks: z.boolean().optional(), workspaceMcpServers: z.boolean().optional(), unreviewedSkills: z.boolean().optional(), mcpSampling: z.boolean().optional(),
    onlyMcpServers: z.array(mcpServerSchema).max(128).optional() }).optional(),
  // What a person tells AMC about themselves (src/you/): false keeps it from every AI on this machine, true also lets a
  // regulated project use it, where it is off otherwise. `settings` fixes personal settings (src/settings/) for everybody here;
  // `startSettings` is only what they begin with, and a person may change it (src/settings/startValues.ts).
  // `textForEveryAi` goes to every AI on this machine, before the files of a folder (src/prompt/context/organisationContext.ts).
  person: z.strictObject({ aboutYou: z.boolean().optional(), settings: z.record(settingIdShape, storedValue).optional(), startSettings: z.record(settingIdShape, storedValue).optional(),
    textForEveryAi: plainText(ORGANISATION_TEXT_LONGEST).optional() }).optional(),
  signing: z.strictObject({ required: z.boolean() }).optional(),
  folderTrust: z.strictObject({ requirePersonConsent: z.boolean() }).optional(),
  // HP-40: selectors that need an electronic signature whether or not the workspace esign policy names them; only adds.
  esign: z.strictObject({ requireSelectors: z.array(esignSelectorSchema).max(32) }).optional(),
  // HP-22 phase 2: residency rules every egress check adds to the workspace's own (rules are conjunctive, so this only adds
  // refusals). Destinations and their regions stay the workspace's signed declarations.
  residency: z.strictObject({ rules: z.array(residencyRuleSchema).min(1).max(64) }).optional(),
  // HP-22 phase 2: the runtime firewall's least strict mode (observe < warn < block); the stricter of this and the
  // workspace's mode wins, and a workspace that turned its firewall off has it on.
  firewall: z.strictObject({ mode: z.enum(["observe", "warn", "block"]) }).optional(),
  // HP-22 phase 2: hooks every native session runs whatever the folder says, on the three events that can refuse. Each is
  // one absolute program, owned by root, that can only deny; a workspace cannot turn them off or answer for them.
  requiredHooks: z.partialRecord(z.enum(["PreToolUse", "UserPromptSubmit", "PermissionRequest"]), z.array(z.strictObject({
    matcher: z.string().max(256).regex(/^(?:\*|[A-Za-z0-9_.-]{1,64}\*?(?:\|[A-Za-z0-9_.-]{1,64}\*?)*)?$/, "an exact tool name, a |-list of names, or a name* prefix").optional(),
    command: z.string().min(2).max(4096).regex(/^\/[^\s\0]+$/, "one absolute program path, without arguments"),
    timeout: z.number().int().min(1).max(60).optional()
  })).min(1).max(16)).optional(),
  // Session start authentication: `full` re-checks the whole history at every SQLite start (src/session/sessionStartPolicy.ts).
  sessions: z.strictObject({ startAuthentication: z.literal("full") }).optional(),
  // Issuers (packets, binders, proofs, certificates) require these strict checks too, as --require-head-anchor and
  // --require-seal-check do on the verify commands (src/ledger/issuanceVerification.ts).
  issuance: z.strictObject({ requireHeadAnchor: z.boolean().optional(), requireSealCheck: z.boolean().optional() }).optional(),
  // HP-22 phase 2, honest-workspace only: each raises a value the workspace signs with its own key, so it binds only a
  // workspace that has not been re-signed by whoever holds that key. The stricter value wins at each decision.
  actionPolicy: z.strictObject({
    requireRunIntegrityAtLeast: z.number().min(0).max(1).optional(),
    requireTrustTierAtLeast: z.enum(TRUST_TIERS).optional(),
    minEffectiveQuestionLevels: z.record(z.string().min(1).max(128), z.number().int().min(0).max(5)).optional(),
    requireAssurancePacks: z.record(z.string().min(1).max(128), z.strictObject({ minScore: z.number().min(0).max(100), maxSucceeded: z.number().int().min(0) })).optional()
  }).optional().describe(`${HONEST_WORKSPACE_ONLY}: raises every Action Policy rule's run-integrity, trust-tier, maturity and assurance floors`),
  approvalQuorum: z.strictObject({
    minApprovals: z.partialRecord(classSchema, z.number().int().min(1).max(10)).optional(),
    requireDistinctUsersFor: z.array(classSchema).max(16).optional(),
    maxTtlMinutes: z.number().int().min(1).max(525_600).optional()
  }).optional().describe(`${HONEST_WORKSPACE_ONLY}: raises the approvals a request needs and caps how long it stays open`),
  retention: z.strictObject({
    minimumDays: z.partialRecord(z.enum(MANAGED_RETENTION_CLASSES), z.number().int().min(1).max(36_500))
  }).optional().describe(`${HONEST_WORKSPACE_ONLY}: the fewest days each record class is kept before pruning`)
});

const managedPolicySchema = z.strictObject({
  type: z.literal("amc.managed-policy"),
  version: z.literal(MANAGED_POLICY_VERSION),
  policyId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  sequence: z.number().int().positive().safe(),
  issuedAt: isoTimeSchema,
  expiresAt: isoTimeSchema.optional(),
  floor: managedFloorSchema
});

const envelopeSchema = z.strictObject({
  policy: z.unknown(),
  signatures: z.array(trustSignatureRowSchema).min(1).max(64).refine(rows => new Set(rows.map(row => row.keyId)).size === rows.length, "one signature per key")
});

const managedRootsSchema = z.strictObject({
  type: z.literal("amc.managed-roots"),
  version: z.literal(1),
  roots: z.array(keyIdSchema).min(1).max(64).refine(roots => new Set(roots).size === roots.length, "duplicate root"),
  threshold: z.number().int().positive().max(64)
}).refine(pin => pin.threshold <= pin.roots.length, "threshold cannot exceed the number of roots");

export type ManagedFloor = z.infer<typeof managedFloorSchema>;
export type ManagedPolicy = z.infer<typeof managedPolicySchema>;
type ManagedRoots = z.infer<typeof managedRootsSchema>;
export type ManagedEnvelope = z.infer<typeof envelopeSchema>;

export type ManagedState =
  | { readonly state: "none" }
  | { readonly state: "active"; readonly policy: ManagedPolicy; readonly envelopeSha256: string; readonly signerKeyIds: readonly string[]; readonly path: string }
  | { readonly state: "refused"; readonly reason: string };

export class ManagedRefusal extends Error {}

function strict<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const first = parsed.error.issues[0];
  throw new ManagedRefusal(`${what}: ${first ? `${first.path.join(".") || "(root)"} ${first.message}` : "invalid"}`);
}

/** The bytes each organisation key signs: a tag, a zero byte, and the SHA-256 of the canonical policy. */
export function managedSigningBytes(policy: ManagedPolicy): Buffer {
  return Buffer.concat([Buffer.from(DOMAIN_TAG, "ascii"), Buffer.from([0]), Buffer.from(sha256Hex(canonicalize(policy)), "hex")]);
}

/** Why nobody should sign this text for every AI, or null. Asked before signing only, so that a new pattern never makes an installed policy unusable. */
function organisationTextProblem(text: string | undefined): string | null {
  const [key] = text === undefined ? [] : secretRegions(text, KEY_SHAPED_SECRET_TYPES);
  return key === undefined ? null : `Line ${lineFinder(text!)(key.start)} of the text for every AI holds what looks like a key. Every AI company would read it. Take it out first.`;
}

/** The policy when somebody may sign it. Throws the reason otherwise. `amc managed sign` and the page for a draft (draftPolicy.ts) both ask it. */
export function signablePolicy(policy: unknown): ManagedPolicy {
  const parsed = parseManagedPolicy(policy), problem = organisationTextProblem(parsed.floor.person?.textForEveryAi);
  if (problem !== null) throw new ManagedRefusal(problem);
  const server = parsed.floor.extensions?.onlyMcpServers?.findIndex(one => secretRegions("url" in one ? one.url : [one.command, ...one.args ?? []].join("\n"), KEY_SHAPED_SECRET_TYPES).length > 0) ?? -1;
  if (server >= 0) throw new ManagedRefusal(`Tool server ${server + 1} of extensions.onlyMcpServers holds what looks like a key. Everybody on the computer could read it. Take it out first.`);
  return parsed;
}

/** Sign a policy with one organisation Ed25519 key; add a second key's row with `addTo` for a rotation. */
export function signManagedPolicy(policy: unknown, privateKeyPem: string, addTo?: ManagedEnvelope): ManagedEnvelope {
  const parsed = signablePolicy(policy);
  const publicKeyPem = createPublicPem(privateKeyPem);
  const keyId = ed25519KeyId(publicKeyPem);
  if (keyId === null) throw new Error("the organisation key must be an Ed25519 private key (PEM)");
  const row = { keyId, publicKeyPem, signature: sign(null, managedSigningBytes(parsed), privateKeyPem).toString("base64") };
  if (addTo !== undefined && canonicalize(parseManagedPolicy(addTo.policy)) !== canonicalize(parsed)) throw new Error("the envelope signs a different policy");
  return { policy: parsed, signatures: [...(addTo?.signatures ?? []).filter(existing => existing.keyId !== keyId), row] };
}

function createPublicPem(privateKeyPem: string): string {
  return createPublicKey(privateKeyPem).export({ format: "pem", type: "spki" }).toString();
}

/** The policy under a strict schema; a newer version names the update the person needs. */
function parseManagedPolicy(value: unknown): ManagedPolicy {
  const version = (value as { version?: unknown } | null)?.version;
  if (typeof version === "number" && version > MANAGED_POLICY_VERSION) {
    throw new ManagedRefusal(`this AMC build is older than the organisation policy (version ${version}); update AMC`);
  }
  return strict(managedPolicySchema, value, "organisation policy");
}

/**
 * The policy when every signature row verifies under the Ed25519 key it names, at least `threshold` of them are pinned
 * roots, it has not expired, and it was not issued more than five minutes in the future. Throws the reason otherwise.
 */
export function verifyManagedEnvelope(value: unknown, pin: ManagedRoots, now: Date): { readonly policy: ManagedPolicy; readonly signerKeyIds: string[] } {
  const envelope = strict(envelopeSchema, value, "organisation policy file");
  const policy = parseManagedPolicy(envelope.policy);
  const bytes = managedSigningBytes(policy);
  const bad = envelope.signatures.find(row => ed25519KeyId(row.publicKeyPem) !== row.keyId || !verifyWithKey(bytes, row.publicKeyPem, Buffer.from(row.signature, "base64")));
  if (bad) throw new ManagedRefusal(`the organisation policy carries a signature by ${bad.keyId} that does not verify`);
  const signerKeyIds = envelope.signatures.map(row => row.keyId).filter(keyId => pin.roots.includes(keyId));
  if (signerKeyIds.length < pin.threshold) {
    throw new ManagedRefusal(`the organisation policy has ${signerKeyIds.length} valid signature(s) by pinned keys; ${pin.threshold} required (pinned: ${pin.roots.join(", ")})`);
  }
  if (policy.expiresAt !== undefined && now.getTime() >= Date.parse(policy.expiresAt)) {
    throw new ManagedRefusal(`the organisation policy "${policy.policyId}" expired at ${policy.expiresAt}; ask your administrator for a fresh one`);
  }
  if (Date.parse(policy.issuedAt) - now.getTime() > MANAGED_CLOCK_SKEW_MS) {
    throw new ManagedRefusal(`the organisation policy "${policy.policyId}" is not valid until ${policy.issuedAt}; check this machine's clock`);
  }
  return { policy, signerKeyIds };
}

export function parseManagedRoots(value: unknown): ManagedRoots {
  return strict(managedRootsSchema, value, "organisation key pin");
}

/** One file in the folder: null when absent; refused when it is a link, not root's, or writable by anyone else. */
function readRootOwnedFile(path: string): Buffer | null {
  let fd: number;
  try {
    // O_NONBLOCK: a FIFO or device opens at once and fstat refuses it, instead of blocking every AMC process.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw new ManagedRefusal(code === "ELOOP" ? `${path} is a symbolic link; it must be a plain file owned by root`
      : `${path} cannot be read (${code ?? String(error)})`);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || !trustedOwner(info.uid) || (info.mode & 0o022) !== 0 || writableByThisProcess(path)) {
      throw new ManagedRefusal(`${path} must be a plain file owned by root and not writable by group, others or this user (sudo install -o root -m 0644)`);
    }
    return boundedRead(fd, MAX_BYTES);
  } finally {
    closeSync(fd);
  }
}

/**
 * HP-22 phase 2: why an organisation hook program cannot be run, or undefined. It must resolve to a plain file owned by
 * root, not writable by group, others or this user, in folders only root can change, so nobody else can swap it.
 */
export function rootOwnedProgramRefusal(path: string): string | undefined {
  try {
    // The configured path itself, never its resolved target: every folder on it is a real folder (lstat, so a symbolic
    // link anywhere fails) owned by root and not writable by anyone else, and the program is a plain file, not a link.
    // With no link on the way, the path AMC spawns is exactly the path checked here.
    if (!isAbsolute(path) || normalize(path) !== path) return `${path} must be an absolute path with no . or .. parts`;
    const info = lstatSync(path);
    if (info.isFile() && trustedOwner(info.uid) && (info.mode & 0o022) === 0 && !writableByThisProcess(path) && unlinkedRootChain(dirname(path))) return undefined;
  } catch (error) {
    return `${path} cannot be checked (${(error as NodeJS.ErrnoException).code ?? "error"})`;
  }
  return `${path} must be a plain program file owned by root, reached through real folders (no symbolic links) only root can change, and not writable by group, others or this user`;
}

/** Like trustedChain, but on the path as written: a symbolic link in any part fails (rootOwnedDirectories uses lstat). */
function unlinkedRootChain(dir: string): boolean {
  if (!rootOwnedDirectories(dir, trustedOwner)) return false;
  for (let current = dir; ; current = dirname(current)) {
    if (writableByThisProcess(current)) return false;
    if (current === dirname(current)) return true;
  }
}

/**
 * Whether `path` and every folder above it is owned by root, not writable by group or others (mode bits), and not
 * writable by this process by any other route (group membership, a macOS ACL): nobody but root can rename anything away.
 */
function trustedChain(path: string): boolean {
  const real = realpathSync(path);
  if (!rootOwnedDirectories(real, trustedOwner)) return false;
  for (let current = real; ; current = dirname(current)) {
    if (writableByThisProcess(current)) return false;
    if (current === dirname(current)) return true;
  }
}

/**
 * Whether the folder is absent: true only when looking it up says "no such file", every folder above it that is
 * missing is missing for the same reason (a folder hidden by a permission error never reads as "no floor"), and the
 * first folder that exists is one only root can change (else someone could have renamed the organisation folder away).
 */
function folderAbsent(dir: string): boolean {
  for (let current = dir; ; current = dirname(current)) {
    try {
      const info = lstatSync(current);
      if (current === dir) return false;
      if (!info.isDirectory()) throw new ManagedRefusal(`${current} is not a folder, so the organisation folder ${dir} cannot be checked`);
      if (!trustedChain(current)) throw new ManagedRefusal(`the organisation folder ${dir} is absent, and ${current} above it cannot be trusted: it and every folder above it must be owned by root and not writable by group, others or this user`);
      return true;
    } catch (error) {
      if (error instanceof ManagedRefusal) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw new ManagedRefusal(`the organisation folder ${dir} cannot be checked (${current}: ${code ?? String(error)})`);
      if (current === dirname(current)) return true;
    }
  }
}

function checkFolder(dir: string): void {
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new ManagedRefusal(`${dir} must be a real folder owned by root, not a symbolic link`);
  if (!trustedChain(dir)) {
    throw new ManagedRefusal(`${dir} and every folder above it must be owned by root and not writable by group, others or this user`);
  }
}

function loadFrom(dir: string, now: Date): ManagedState {
  if (folderAbsent(dir)) return { state: "none" };
  checkFolder(dir);
  const pinPath = join(dir, MANAGED_ROOTS_FILE), policyPath = join(dir, MANAGED_POLICY_FILE);
  const pinBytes = readRootOwnedFile(pinPath), policyBytes = readRootOwnedFile(policyPath);
  if (pinBytes === null && policyBytes === null) return { state: "none" };
  if (policyBytes === null) throw new ManagedRefusal(`the key pin ${pinPath} names an organisation policy that is not installed (${policyPath})`);
  if (pinBytes === null) throw new ManagedRefusal(`an organisation policy is installed at ${policyPath} but its key pin ${pinPath} is missing`);
  const pin = parseManagedRoots(parseJson(pinBytes, pinPath));
  const { policy, signerKeyIds } = verifyManagedEnvelope(parseJson(policyBytes, policyPath), pin, now);
  return { state: "active", policy, envelopeSha256: sha256Hex(policyBytes), signerKeyIds, path: policyPath };
}

function parseJson(bytes: Buffer, path: string): unknown {
  try { return parseTrustJson(bytes, path); }
  catch (error) { throw new ManagedRefusal(error instanceof Error ? error.message.replace(/^TRUST_LIST_INVALID: /, "") : String(error)); }
}

/** Read the organisation floor now. Never throws: anything that cannot be trusted is the `refused` state. */
export function loadManagedState(now: Date = new Date()): ManagedState {
  const dir = MANAGED_DIR;
  if (dir === null) return { state: "none" };
  try {
    return loadFrom(dir, now);
  } catch (error) {
    return { state: "refused", reason: error instanceof ManagedRefusal ? error.message : `the organisation folder ${dir} cannot be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}
