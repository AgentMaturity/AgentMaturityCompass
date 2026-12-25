import { realpathSync } from "node:fs";
import { z } from "zod";
import { credentialRef } from "../../credentials/credentialRef.js";
import { CredentialVaultLockedError } from "../../credentials/credentialsVault.js";
import type { LocalCredentialsService } from "../../credentials/localCredentialsService.js";
import { sha256Hex } from "../../utils/hash.js";
import { OAuthRefusal } from "../oidc/jwtVerify.js";
import { issuedClientId } from "./registration.js";

const entry = z.strictObject({ v: z.literal(1), clientId: issuedClientId, subjectHash: z.string().regex(/^[a-f0-9]{64}$/),
  refreshToken: z.string().regex(/^[!-~]{8,16384}$/), renewedAt: z.number().int().positive() });
export type KeptSignIn = z.infer<typeof entry>;
export type OpenStore = () => LocalCredentialsService;
export class SignInRequired extends Error {
  constructor(readonly forgetClient = false) { super("Sign in to ChatGPT again."); }
}
export class TryLater extends Error {
  constructor(message = "AMC could not get an answer from OpenAI. Your sign-in stays. Try again in a minute.") { super(message); }
}
/** OpenAI has no part in this fault, so the words name the key store. */
export function storeFault(error: unknown): TryLater {
  return new TryLater(error instanceof CredentialVaultLockedError ? error.words
    : "AMC could not open its key store. Your sign-in stays. Try again in a minute.");
}

export function ownerKey(workspace: string, principal: string): string {
  return sha256Hex(JSON.stringify([realpathSync(workspace), principal]));
}
type Exchange = { refresh_token: string; access_token: string; expires_in: number; scope?: string };
type Rotation = { entry: KeptSignIn; pair: Exchange; started: number; saved: boolean };
type PlanStore = {
  save(value: KeptSignIn): Promise<void>;
  read(): Promise<KeptSignIn | null>;
  take(): Promise<KeptSignIn | null>;
  renew(expected: KeptSignIn, exchange: (current: KeptSignIn) => Promise<Exchange>): Promise<Rotation>;
};

export function signInStore(workspace: string, principal: string, open: OpenStore): PlanStore {
  const ref = credentialRef("AMC_CHATGPT_SIGN_IN_" + ownerKey(workspace, principal).slice(0, 32));
  async function modify<T>(compute: (current: KeptSignIn | null) => Promise<{ value?: string | null; result: T }>): Promise<T> {
    const store = open();
    try {
      return await store.modify(ref, async raw => {
        let current: KeptSignIn | null = null;
        if (raw !== null) {
          // An entry that somebody changed is no sign-in. The next sign-in replaces it, and Disconnect removes it.
          try { current = entry.parse(JSON.parse(raw)); } catch { current = null; }
        }
        return compute(current);
      }, { lockTimeoutMs: 30_000 });
    } finally { await store.close(); }
  }
  return {
    async save(value) {
      await modify(async current => {
        if (current) throw new SignInRequired();
        return { value: JSON.stringify(entry.parse(value)), result: undefined };
      });
    },
    read: () => modify(async current => ({ result: current })),
    take: () => modify(async current => ({ result: current, value: null })),
    async renew(expected, exchange) {
      // Hand out access only after modify commits. A write failure after a successful exchange
      // is the one exception: use the replacement in memory until this run ends.
      let exchanged: Rotation | undefined;
      try {
        const result = await modify<Rotation | SignInRequired>(async current => {
          if (!current || current.subjectHash !== expected.subjectHash || current.clientId !== expected.clientId)
            throw new SignInRequired();
          const started = Date.now();
          try {
            const pair = await exchange(current);
            const next = entry.parse({ ...current, refreshToken: pair.refresh_token, renewedAt: started });
            exchanged = { entry: next, pair, started, saved: false };
            return { value: JSON.stringify(next), result: { ...exchanged, saved: true } };
          } catch (error) {
            if (error instanceof OAuthRefusal && error.status < 500 && error.code)
              return { value: null, result: new SignInRequired(error.code === "invalid_client") };
            throw new TryLater();
          }
        });
        if (result instanceof SignInRequired) throw result;
        return result;
      } catch (error) {
        if (exchanged) return exchanged;
        throw error instanceof SignInRequired || error instanceof TryLater ? error : storeFault(error);
      }
    }
  };
}
