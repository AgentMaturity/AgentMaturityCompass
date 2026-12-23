import { createHmac, randomBytes, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import qrcode from "qrcode-generator";
import { z } from "zod";
import { hostFactorKey } from "../identity/hostVault.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { toBase32 } from "../utils/base32.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { secretEquals } from "../utils/secretEquals.js";
import { workspaceFactorKey } from "../vault/vault.js";
import { listVerifiedUsers, usersConfigPath } from "./authApi.js";
import { acceptedStep } from "./totp.js";

export type FactorAccount = { root: string; kind: "workspace" | "host"; userId: string; username: string };
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const stateSchema = z.object({
  v: z.literal(1), generation: z.string().regex(/^[a-f0-9]{32}$/), recovering: z.boolean(),
  previous: z.number().int().nonnegative(), recovery: z.array(hex).max(8),
  attempts: z.number().int().nonnegative().max(5), until: z.number().int().nonnegative()
}).strict();
type State = z.infer<typeof stateSchema>;
const randomId = () => randomBytes(16).toString("hex");
const codeHash = (value: string) => sha256Hex(value.replace(/[ -]/g, "").toUpperCase());
const directory = (account: FactorAccount) => account.kind === "host" ? "host-vault/operator-factors" : ".amc/studio/operator-factors";
const subject = (account: FactorAccount) => sha256Hex(canonicalize([account.kind, account.userId, account.username]));
const file = (account: FactorAccount) => directory(account) + "/" + subject(account) + ".json";
export const ownerFactorPath = (account: FactorAccount) => join(account.root, file(account));
const rootKey = (account: FactorAccount, create: boolean) => account.kind === "host"
  ? hostFactorKey(account.root, create) : workspaceFactorKey(account.root, create);

function mac(key: KeyObject, account: FactorAccount, domain: string, value: string) {
  return createHmac("sha256", key).update(canonicalize(["amc/owner-factor/v1", subject(account), domain, value])).digest();
}

function manualKey(account: FactorAccount, generation: string) {
  return toBase32(mac(rootKey(account, true), account, "totp", generation).subarray(0, 20)).toUpperCase();
}

function load(account: FactorAccount, readOnly = false): State | null {
  const bytes = readContainedOrNull(account.root, file(account), 8192);
  if (!bytes) return null;
  const { state, tag } = JSON.parse(bytes.toString("utf8"));
  if (readOnly) return stateSchema.parse(state);
  const expected = mac(rootKey(account, false), account, "state", canonicalize(state)).toString("hex");
  if (!secretEquals(expected, tag)) throw new Error("Authenticator record cannot be verified.");
  return stateSchema.parse(state);
}

function store(account: FactorAccount, next: State): void {
  const state = stateSchema.parse(next);
  const tag = mac(rootKey(account, false), account, "state", canonicalize(state)).toString("hex");
  writeContained(account.root, file(account), JSON.stringify({ state, tag }), 0o600);
}

function locked<T>(account: FactorAccount, operation: () => T): T {
  return withControlFileLock({ root: ensureContainedDir(account.root, directory(account)), name: "operator", operation });
}

// The signed session commits to the current random generation. It never carries the preimage.
// A locked reader can compare this one fact without asking for the operator key. Only unlocked,
// MAC-verified state is used to enroll, recover, or check any authenticator code.
const commitment = (account: FactorAccount, generation: string) =>
  sha256Hex(canonicalize(["amc/active-factor/v1", subject(account), generation])).slice(0, 32);

export function matchesSignedEnrollment(account: FactorAccount, signed: string, vaultLocked: boolean): boolean {
  const current = load(account, vaultLocked);
  return !!current && !current.recovering && secretEquals(commitment(account, current.generation), signed);
}

export function factorGeneration(account: FactorAccount): string | null {
  const current = load(account);
  return current && !current.recovering ? commitment(account, current.generation) : null;
}

/** A phone was linked, and the file about it is gone. */
export class LinkedPhoneMissingError extends Error {
  constructor(username: string) {
    super(`AMC linked a phone to ${username} before, but the file about it is not here, so AMC does not link another one. Put .amc/studio/operator-factors back from a backup `
      + `or from the computer where ${username} linked the phone. No copy? Make a new account: amc user add --username <new name> --role OWNER, then amc user protect <new name>.`);
    this.name = "LinkedPhoneMissingError";
  }
}

/** False only when no phone was ever linked: every way to a first phone asks here. The signed list of accounts remembers
 * the phone once a spare code has set a password, so one code and a deleted file do not open the account. */
export function factorConfigured(account: FactorAccount): boolean {
  if (load(account) !== null) return true;
  if (account.kind === "workspace" && existsSync(usersConfigPath(account.root))
    && listVerifiedUsers(account.root).users.some(user => user.userId === account.userId && user.phoneLinked)) throw new LinkedPhoneMissingError(account.username);
  return false;
}

function fail(account: FactorAccount, state: State) {
  const attempts = state.attempts + 1;
  store(account, attempts >= 5 ? { ...state, attempts: 0, until: Date.now() + 60_000 } : { ...state, attempts });
  return null;
}

/** Serialize replay and lockout counters across both Studio and the CLI. */
export function checkOwnerCode(account: FactorAccount, input: string): string | null {
  return locked(account, () => {
    const current = load(account);
    const now = Date.now();
    if (!current || current.recovering || current.until > now) return null;
    const previous = acceptedStep(manualKey(account, current.generation), input, current.previous, now);
    if (previous === null) return fail(account, current);
    store(account, { ...current, previous, attempts: 0, until: 0 });
    return commitment(account, current.generation);
  });
}

/** The codes that stay when this one is used, or null when it is not on the list. */
function without(current: State, code: string): string[] | null {
  const digest = codeHash(code);
  const remaining = current.recovery.filter(hash => !secretEquals(hash, digest));
  return remaining.length === current.recovery.length ? null : remaining;
}

/** One spare code for a new password. The linked phone and its sessions stay. Without `spend` nothing changes;
 * with it the code leaves the list. `left` counts the codes that stay when this one is used. `phoneWorks` is false
 * when somebody began to link another phone and never finished. */
export function spareCode(account: FactorAccount, input: string, spend: boolean):
  { left: number; phoneWorks: boolean } | { refused: "wrong" | "paused" } {
  return locked(account, () => {
    const current = load(account);
    if (!current) return { refused: "wrong" };
    if (current.until > Date.now()) return { refused: "paused" };
    const recovery = without(current, input);
    if (!recovery) { fail(account, current); return { refused: "wrong" }; }
    if (spend) store(account, { ...current, recovery, attempts: 0, until: 0 });
    return { left: recovery.length, phoneWorks: !current.recovering };
  });
}

function replace(account: FactorAccount, current: State, recovery: string | undefined) {
  if (!recovery || current.until > Date.now()) return null;
  const remaining = without(current, recovery);
  if (!remaining) return fail(account, current);
  // Retire the old authenticator and all sessions tied to its generation before displaying a replacement.
  const generation = randomId();
  store(account, { ...current, generation, recovering: true, attempts: 0, until: 0, recovery: remaining });
  return generation;
}

/** The caller must check the password and local setup authority before starting first enrollment.
 * A recovery code only permits replacement. It never opens a session by itself. */
export function beginEnrollment(account: FactorAccount, recovery?: string) {
  const generation = randomId();
  const prepared = locked(account, () => {
    const current = load(account);
    const previous = current ? replace(account, current, recovery) : null;
    if ((current && !previous) || (!current && recovery !== undefined)) throw new Error("Use a current recovery code.");
    return { previous, key: manualKey(account, generation) };
  });
  const label = encodeURIComponent(account.username).replaceAll("%3A", "-");
  const uri = `otpauth://totp/AMC:${label}?secret=${prepared.key}&issuer=AMC&algorithm=SHA1&digits=6&period=30`;
  const qr = qrcode(0, "M");
  qr.addData(uri);
  qr.make();
  const recoveryCodes = Array.from({ length: 8 }, () => randomId().toUpperCase().match(/.{8}/g)!.join("-"));
  const recoveryHashes = recoveryCodes.map(codeHash);
  const expires = Date.now() + 10 * 60_000;
  let remaining = 5;
  return {
    view: { manualKey: prepared.key, qr: Array.from({ length: qr.getModuleCount() }, (_, y) =>
      Array.from({ length: qr.getModuleCount() }, (_, x) => qr.isDark(y, x) ? 1 : 0).join("")), recoveryCodes },
    confirm(input: string): string | null {
      if (Date.now() >= expires || remaining-- <= 0) return null;
      const previous = acceptedStep(prepared.key, input, -1, Date.now());
      if (previous === null) return null;
      return locked(account, () => {
        const current = load(account);
        if ((current?.generation ?? null) !== prepared.previous || (current && !current.recovering)) return null;
        if (!secretEquals(manualKey(account, generation), prepared.key)) return null;
        store(account, { v: 1, generation, previous, recovery: recoveryHashes, recovering: false, attempts: 0, until: 0 });
        remaining = 0;
        return commitment(account, generation);
      });
    }
  };
}
