/**
 * Connecting OpenRouter with one press. The person approves a key for AMC on OpenRouter's own page, the browser brings a
 * one-time code back to this computer, and the next `status` of the same signed-in owner swaps the code for the key.
 * OpenRouter's rules, read on 2026-12-23 (openrouter.ai/docs/use-cases/oauth-pkce.md): the only local return address it
 * names is `localhost`, on any port; `state` comes back unchanged with a code, and not at all when the person cancels; a
 * key has no limit and no end unless they are asked for, and the person can still change both on that page.
 */
import { z } from "zod";
import { aiCompany } from "../llm/aiCompanies.js";
import { notAllowed, type KeyTest } from "../llm/companyKeys.js";
import { askCompany, assertMayAsk, within } from "../llm/companyRequest.js";
import { readBoundedResponseText } from "../utils/readBoundedResponseText.js";
import type { OwnerScope } from "./chatgpt/session.js";
import { generatePkceVerifier, pkceChallengeS256 } from "./oidc/pkce.js";
import { oneTimeReturn, type OneTimeReturn } from "./oneTimeReturn.js";

const APPROVE = "https://openrouter.ai/auth";
const KEYS = "https://openrouter.ai/api/v1/auth/keys";
const { name: NAME, keyPage } = aiCompany("openrouter");
/** What the person may let AMC ask for: a spending limit in US dollars, and the days until the key ends. */
export const KEY_LIMITS_USD = [5, 10, 25, 50] as const, KEY_DAYS = [7, 30, 90] as const;
interface KeyWish { readonly confirmed?: true; readonly limitUsd: typeof KEY_LIMITS_USD[number]; readonly days: typeof KEY_DAYS[number] }
/** How long the page can still ask how a sign-in ended. */
const REMEMBERED_MS = 10 * 60_000;

export type SignInState = { readonly state: "waiting"; readonly expiresAt: number }
  | { readonly state: "connected" | "denied" | "expired" | "failed"; readonly reason: string };

interface SignIn {
  readonly confirmed: boolean;
  readonly workspace: string; readonly verifier: string; readonly back: OneTimeReturn<string>; readonly forget: NodeJS.Timeout;
  /** Set once the browser is back or the time is over. Two requests at the same moment share it. */
  end: Promise<SignInState> | null;
}
/** One per signed-in owner: a second press replaces the first. */
const signIns = new Map<string, SignIn>();
const ownerKey = (scope: OwnerScope): string => JSON.stringify([scope.workspace, scope.principalId, scope.session]);

function drop(id: string): void {
  const signIn = signIns.get(id);
  if (signIn === undefined) return;
  clearTimeout(signIn.forget);
  signIn.back.close();
  signIns.delete(id);
}

/** Opens the return address and gives the page of OpenRouter to open. Throws what `notAllowed` puts into words. */
export async function beginOpenRouterSignIn(scope: OwnerScope, { limitUsd, days, confirmed }: KeyWish): Promise<{ readonly open: string; readonly expiresAt: number; readonly says: string }> {
  assertMayAsk(scope.workspace, "openrouter", APPROVE);
  const id = ownerKey(scope), verifier = generatePkceVerifier();
  const back = await oneTimeReturn({ host: "localhost", path: "/callback", cancelsWithoutState: true,
    done: `Return to AMC to finish connecting ${NAME}. You may close this tab.`, accept: (code) => code });
  drop(id);
  signIns.set(id, { confirmed: confirmed === true, workspace: scope.workspace, verifier, back, end: null, forget: setTimeout(() => { drop(id); }, REMEMBERED_MS).unref() });
  const open = new URL(APPROVE);
  open.search = new URLSearchParams({ callback_url: back.address, code_challenge: pkceChallengeS256(verifier), code_challenge_method: "S256", state: back.state,
    key_label: "Agent Maturity Compass", limit: String(limitUsd), expiration: `${days}-days` }).toString();
  return { open: open.href, expiresAt: back.expiresAt,
    says: `Approve a key for AMC on ${NAME}'s page. AMC asks for a limit of ${limitUsd} US dollars and an end after ${days} days. You can change both there.` };
}

/** Swaps the code for the key and hands the key to `keep`. No reason holds the code, the verifier, the key or OpenRouter's own words. */
async function redeem(workspace: string, code: string, verifier: string, keep: (key: string) => Promise<KeyTest>): Promise<SignInState> {
  const failed = (reason: string): SignInState => ({ state: "failed", reason });
  let response: Response;
  try {
    response = await askCompany(workspace, "openrouter", KEYS, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }), signal: within(undefined) });
  } catch (error) {
    return failed(notAllowed(error, NAME)?.words
      ?? `AMC could not reach ${NAME} to finish the sign-in. Nothing was saved. Check your internet connection and start the sign-in again.`);
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* only the status counts */ }
    return failed(`${NAME} did not give AMC a key (its answer was ${response.status}). Nothing was saved. Start the sign-in again.`);
  }
  try {
    const { key } = z.object({ key: z.string() }).parse(JSON.parse(await readBoundedResponseText(response, 65_536, { missing: "no answer", overflow: "too long" })));
    return { state: "connected", reason: (await keep(key)).reason };
  } catch { return failed(`${NAME} answered, but AMC could not keep the key. Delete the key for AMC at ${keyPage}, then start the sign-in again.`); }
}

const ENDED = {
  denied: `The sign-in was cancelled on ${NAME}'s page. Nothing was saved.`,
  expired: "The sign-in took longer than five minutes, so it ended. Nothing was saved. Start it again.",
  failed: `The answer from ${NAME}'s page was not complete. Nothing was saved. Start the sign-in again.`
} as const;

/** How the sign-in of this owner stands; null when none was started. The first question after the approval finishes it. */
export async function openRouterSignIn(scope: OwnerScope, keep: (key: string, confirmed: boolean) => Promise<KeyTest>): Promise<SignInState | null> {
  const signIn = signIns.get(ownerKey(scope));
  if (signIn === undefined) return null;
  if (signIn.end === null) {
    const outcome = signIn.back.take();
    if (outcome.state === "waiting") return { state: "waiting", expiresAt: signIn.back.expiresAt };
    signIn.end = outcome.state === "received" ? redeem(scope.workspace, outcome.grant, signIn.verifier, key => keep(key, signIn.confirmed))
      : Promise.resolve({ state: outcome.state, reason: ENDED[outcome.state] });
  }
  return signIn.end;
}

/** Closes the return address and forgets the sign-in: of one owner, or of the whole workspace. */
export function endOpenRouterSignIns(workspace: string, owner?: Pick<OwnerScope, "principalId" | "session">): void {
  for (const [id, signIn] of [...signIns]) if (owner === undefined ? signIn.workspace === workspace : id === ownerKey({ workspace, ...owner })) drop(id);
}
