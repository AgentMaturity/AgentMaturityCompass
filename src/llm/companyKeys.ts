/**
 * One key goes to one company, the one the person named, at that company's own address. The page and the terminal share
 * this file, so both follow the same rule: AMC asks the company first, and keeps no key the company refuses. No message
 * here holds a key.
 */
import { checkpointRootInWorkspace } from "../catalog/compiler/activate.js";
import { credentialRef, type CredentialRef } from "../credentials/credentialRef.js";
import { ShadowedWriteError } from "../credentials/credentialsErrors.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { ManagedModelRefused } from "../managed/managedFloor.js";
import { noWayOut } from "../net/networkFailure.js";
import { EgressBlocked, isEgressRefusal } from "../residency/checkEgress.js";
import { AI_COMPANY_IDS, aiCompany, companyKeyName, guessCompany, type AiCompanyId } from "./aiCompanies.js";
import { askWithKey, BrokenKeyError, ProxyUnusable, type CompanyKey } from "./companyRequest.js";
import { agentKeyLine, agentKeys, type AiPlace, AIS_BROKEN, AIS_UNTRUSTED, AisRefused, AisUnreadable, checkedKeyName, hostOf, OTHER_ADDRESS, ownAddresses, ownPlace, placeOf } from "./workspaceAis.js";

export interface KeyTest {
  readonly test: "accepted" | "refused" | "not-tested";
  /** Always a sentence for the person. */
  readonly reason: string;
}

/** A key AMC does not keep, and why. */
export class CompanyKeyRefused extends Error {
  constructor(readonly status: 400 | 409 | 422, readonly code: "A4_KEY_FORM" | "A4_KEY_OTHER_COMPANY" | "A4_KEY_REFUSED" | "A4_KEY_OTHER_ADDRESS" | "A4_KEY_MISSING" | "A4_KEY_REPLACE", message: string) {
    super(message);
    this.name = "CompanyKeyRefused";
  }
}

const noRulesHere = (name: string): string =>
  `AMC cannot check its rules in a folder that holds AMC's own files, such as your home folder, so nothing was sent to ${name}. Start from the folder you work in.`;

/** Why AMC may not ask this company at all; null when `error` is something else. Nothing was sent in these cases. */
export function notAllowed(error: unknown, name: string): { readonly code: string; readonly words: string } | null {
  if (error instanceof ManagedModelRefused) return { code: error.code, words: `The rules your organization set for AMC do not allow ${name}, so nothing was sent.` };
  if (error instanceof ProxyUnusable) return { code: "PROXY_UNUSABLE", words: error.message };
  if (error instanceof AisUnreadable) return { code: error.code, words: error.message };
  if (!isEgressRefusal(error)) return null;
  if (!(error instanceof EgressBlocked)) return { code: error.code, words: `An emergency stop (kill switch) is on in this workspace, so nothing was sent to ${name}.` };
  if (error.decision.detail === "ai_addresses_unverifiable") return { code: "AIS_UNREADABLE", words: AIS_BROKEN };
  if (error.decision.detail === "ai_addresses_untrusted") return { code: "AIS_UNTRUSTED", words: AIS_UNTRUSTED };
  if (error.decision.detail === "ai_has_another_address") return { code: "AMC_RESIDENCY_EGRESS_BLOCKED", words: OTHER_ADDRESS };
  return { code: "AMC_RESIDENCY_EGRESS_BLOCKED", words: error.decision.detail === "control_checkpoint_root_in_workspace"
    ? noRulesHere(name)
    : `The rules of this workspace for where data may go do not allow ${name}, so nothing was sent. To see them, run: amc residency status` };
}

/** Throws in such a folder, before anything is asked or written there. */
export function assertRulesHere(workspace: string, name: string): void {
  if (holdsOwnFiles(workspace)) throw new Error(noRulesHere(name));
}

/** What a company means with a 400: Google and xAI answer so to a wrong key, Anthropic to a key that fits no single workspace. */
function refusedWith400(id: AiCompanyId, says: string): boolean {
  return id === "xai" || (id === "gemini" && says.includes("API_KEY_INVALID"));
}

/** Asked before the network guard, which would write its refusal into this folder and so turn a home folder into a workspace. */
function holdsOwnFiles(workspace: string): boolean {
  try { return checkpointRootInWorkspace(workspace); } catch { return false; } // the guard then says what is wrong
}

/** The test at an address that an owner named: what the company itself means with an answer says nothing about a server of the firm. */
function ownAddressSays(host: string, status: number | null): KeyTest {
  if (status === null) return { test: "not-tested", reason: `AMC has no test for a key at ${host}. Your first chat shows whether it works.` };
  if (status >= 200 && status < 300) return { test: "accepted", reason: `${host} answers and accepts this key.` };
  if (status === 401 || status === 403) return { test: "refused", reason: `${host} did not accept this key.` };
  return { test: "not-tested", reason: status === 404 ? `${host} answers, but it gives no list of models there. Look at the address. If it is right, your first chat shows whether it works.`
    : `${host} answered with ${status}, so the key is not tested. Try again in a few minutes.` };
}

/** Tests a saved key at the one address it belongs to. A key alone, as text, is tested at the company. */
export async function testCompanyKey(workspace: string, id: AiCompanyId, key: CompanyKey): Promise<KeyTest> {
  const host = typeof key === "object" && key?.place.own ? hostOf(key.place) : null, name = host ?? aiCompany(id).name;
  if (holdsOwnFiles(workspace)) return { test: "not-tested", reason: noRulesHere(name) };
  let answer: Awaited<ReturnType<typeof askWithKey>>;
  try { answer = await askWithKey(workspace, id, key); }
  catch (error) {
    if (error instanceof BrokenKeyError) return { test: "refused", reason: error.message };
    // The error's own text stays out: a network error can quote the request. AMC's own words about the way out may be read.
    return { test: "not-tested", reason: notAllowed(error, name)?.words ?? noWayOut(error)
      ?? `AMC could not reach ${name}, so the key is not tested yet. Check your internet connection, then test the key again.` };
  }
  if (host !== null) return ownAddressSays(host, answer?.status ?? null);
  if (answer === null) return { test: "not-tested", reason: `AMC has no test for a key from ${name}. Your first chat shows whether the key works.` };
  const { status, says } = answer;
  if (status >= 200 && status < 300) return { test: "accepted", reason: `${name} accepts this key.` };
  if (status === 401 && id === "gemini") // Google's page, read on 2026-12-23 (aistudio.google.com/docs/api-key): up to a minute until a new key works
    return { test: "refused", reason: `${name} did not accept this key. A new key can need a minute: wait, then try again. If the key is not new, copy it again from your ${name} account.` };
  if (status === 401 || (status === 400 && refusedWith400(id, says)))
    return { test: "refused", reason: `${name} did not accept this key. Copy it again from your ${name} account, or make a new one.` };
  if (status === 403) return { test: "refused", reason: `${name} did not let this key in. ${name} may not serve your country or network: if you use a VPN, try without it. `
    + `Or the key is limited to some uses: look at it in your ${name} account.` };
  if (status === 400 && id === "anthropic" && says.includes("anthropic-workspace-id"))
    return { test: "refused", reason: "This key belongs to a whole Anthropic organization. AMC needs a key for one workspace: make a new key in your Anthropic account and choose a workspace for it." };
  return { test: "not-tested", reason: `${name} could not check the key just now (its answer was ${status}). Test the key again in a few minutes.` };
}

/** One long word of visible characters. It is checked before the key goes into a request. */
const KEY_FORM = /^[!-~]{8,4096}$/;

/** Throws the store's own errors when it can take no key for this company: one in the environment wins, or the store is closed. */
export function assertKeyCanBeKept(store: LocalCredentialsService, id: AiCompanyId, name = companyKeyName(id)): void {
  const ref = credentialRef(name), { source } = store.describe(ref);
  if (source === "env") throw new ShadowedWriteError(ref, source);
  store.assertPassphrase();
}

/** The name that a new key for this company gets: its usual one, or the one of the address that an owner named. `seen` is the address the person looked at; a key goes nowhere else. */
export function keyPlaceFor(workspace: string, id: AiCompanyId, seen?: string): { readonly keyName: string; readonly place: AiPlace | null } {
  const { name } = aiCompany(id), own = ownPlace(workspace, id);
  if (own?.baseUrl === seen && own?.keyName !== null) return { keyName: own?.keyName ?? companyKeyName(id), place: own };
  throw new CompanyKeyRefused(422, "A4_KEY_OTHER_ADDRESS", `${own === null ? `Questions for ${name} go to ${name} again, so AMC does not take a key for another address.`
    : own.keyName === null ? `Questions for ${name} go to ${hostOf(own)} in this workspace, and no key goes there.`
    : seen !== undefined ? "An owner changed this address while you read it. Look at the page again."
      : `Questions for ${name} go to ${hostOf(own)} in this workspace, with a key of its own. So AMC needs no key from ${name}.`} Nothing was sent and nothing was saved.`);
}

/**
 * Tests a key and keeps it unless its company refuses it; an older key stays until then. `save` runs after the company
 * answered: it looks up again whether this person may still do it.
 */
export async function keepCompanyKey(store: LocalCredentialsService, workspace: string, id: AiCompanyId, typed: string,
  save?: (key: string) => Promise<void>, seen?: string): Promise<KeyTest> {
  const { keyName, place } = keyPlaceFor(workspace, id, seen);
  assertKeyCanBeKept(store, id, keyName);
  const { name } = aiCompany(id), ref = credentialRef(keyName), key = typed.trim(), before = store.describe(ref);
  assertKeyFits(id, place, key);
  const tested = await testCompanyKey(workspace, id, place === null ? key : { place, value: key });
  if (tested.test === "refused") throw new CompanyKeyRefused(422, "A4_KEY_REFUSED", `${tested.reason} ${before.configured ? "The key you saved before is still in use." : "Nothing was saved."}`);
  if (save) await save(key); else await store.set(ref, key);
  return tested;
}

/** Refuses what cannot be a key for this place, before it goes out. `place`: an address that an owner named, or null for the company itself. */
function assertKeyFits(id: AiCompanyId, place: AiPlace | null, key: string): void {
  const { name } = aiCompany(id);
  if (!KEY_FORM.test(key)) throw new CompanyKeyRefused(400, "A4_KEY_FORM", `This is not a whole key. A key is one long word without spaces. Copy it again from your ${name} account. Nothing was sent and nothing was saved.`);
  const other = guessCompany(key.slice(0, 8));
  if (other !== null && place !== null) throw new CompanyKeyRefused(422, "A4_KEY_OTHER_COMPANY", `This looks like a key from ${aiCompany(other).name}, and such a key goes only to ${aiCompany(other).name}. Ask the people who run ${hostOf(place)} for a key of theirs. Nothing was sent and nothing was saved.`);
  if (other !== null && other !== id) {
    const maker = aiCompany(other).name;
    throw new CompanyKeyRefused(422, "A4_KEY_OTHER_COMPANY", `This looks like a key from ${maker}, not from ${name}. Nothing was sent and nothing was saved. Choose ${maker}, or paste your key from ${name}.`);
  }
}

/** Asked when the person presses, and again right before the key is written: somebody may have saved one meanwhile. */
export function assertMayReplace(keyName: string, current: string | null, confirmed: boolean): void {
  if (current !== null && !confirmed) throw new CompanyKeyRefused(409, "A4_KEY_REPLACE", `A key is saved as ${keyName} already. Replace it?`);
}

/**
 * A key for one agent alone. Tests the key at the place where the questions for this company go now, and saves it when it
 * was typed. The answer holds the line that an owner signs (src/llm/workspaceAis.ts): until then no agent uses the key.
 * `save` runs after the company answered: it looks up again whether this person may still do it.
 */
export async function keepAgentKey(store: LocalCredentialsService, workspace: string, id: AiCompanyId, named: string, typed: string | null, confirmed: boolean,
  save?: (key: string, ref: CredentialRef) => Promise<void>): Promise<KeyTest & { readonly line: string }> {
  const place = placeOf(workspace, id)!;
  if (place.keyName === null) throw new AisRefused(`Questions for ${aiCompany(id).name} go to ${hostOf(place)} here, and no key goes there. So an agent needs none of its own.`);
  const keyName = checkedKeyName(named, place.own ? null : id), ref = credentialRef(keyName);
  if (place.keyName === keyName) throw new AisRefused(`${keyName} is the key that every agent uses already. Give this one a name of its own.`);
  const taken = [...ownAddresses(workspace).map(one => ({ keyName: one.keyName, baseUrl: one.address })), ...agentKeys(workspace)].find(one => one.keyName === keyName && one.baseUrl !== place.baseUrl);
  if (taken !== undefined) throw new AisRefused(`The key ${keyName} belongs to ${new URL(taken.baseUrl).host} already. Give this one a name of its own.`);
  const saved = store.stored(ref), key = typed?.trim() ?? store.resolve(ref);
  if (key === null) throw new CompanyKeyRefused(422, "A4_KEY_MISSING", `The key ${keyName} is not saved yet. Paste it, or save it in the terminal: amc credentials set ${keyName}`);
  if (typed !== null) {
    assertKeyCanBeKept(store, id, keyName);
    assertMayReplace(keyName, saved, confirmed);
  }
  assertKeyFits(id, place.own ? place : null, key);
  const tested = await testCompanyKey(workspace, id, { place, value: key });
  if (tested.test === "refused") throw new CompanyKeyRefused(422, "A4_KEY_REFUSED", `${tested.reason} Nothing was changed.`);
  if (typed !== null) await (save === undefined ? store.modify(ref, async current => { assertMayReplace(keyName, current, confirmed); return { value: key, result: undefined }; }) : save(key, ref));
  return { ...tested, line: agentKeyLine(keyName, place.baseUrl) };
}

/** The same for the terminal, where a person types the name a key is stored under. Null: no AI company's name, so it was stored as it is. */
export async function keepNamedKey(store: LocalCredentialsService, workspace: string, ref: CredentialRef, typed: string): Promise<KeyTest | null> {
  const id = AI_COMPANY_IDS.find((company) => companyKeyName(company) === ref);
  if (id !== undefined) return keepCompanyKey(store, workspace, id, typed);
  await store.set(ref, typed);
  return null;
}
