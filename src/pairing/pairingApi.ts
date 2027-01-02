import type { ServerResponse } from "node:http";
import { claimPairingCode, claimPairingCodeAsync, pairingTokenFromCookie, verifyPairingToken } from "./pairingCodes.js";

function setPairingCookie(res: ServerResponse, token: string, maxAgeSeconds: number): void {
  res.setHeader("set-cookie", `amc_pairing=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.max(60, maxAgeSeconds)}`);
}

export function clearPairingCookie(res: ServerResponse): void {
  // Signing out clears the sign-in in the same answer, so this line stands beside that one.
  res.appendHeader("set-cookie", "amc_pairing=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
}

export function claimPairingForResponse(params: {
  workspace: string;
  code: string;
  res: ServerResponse;
  ttlSeconds?: number;
}): { ok: boolean; error?: string; pairingId?: string; expiresTs?: number } {
  const claimed = claimPairingCode({
    workspace: params.workspace,
    code: params.code,
    pairingTtlMs: Math.max(60, params.ttlSeconds ?? 10 * 60) * 1000
  });
  return pairingClaimForResponse(params, claimed);
}

function pairingClaimForResponse(params: Parameters<typeof claimPairingForResponse>[0], claimed: ReturnType<typeof claimPairingCode>): ReturnType<typeof claimPairingForResponse> {
  if (!claimed.ok || !claimed.token || !claimed.expiresTs) {
    return {
      ok: false,
      error: claimed.error ?? "pairing claim failed"
    };
  }
  setPairingCookie(params.res, claimed.token, Math.max(60, Math.floor((claimed.expiresTs - Date.now()) / 1000)));
  return {
    ok: true,
    pairingId: claimed.pairingId,
    expiresTs: claimed.expiresTs
  };
}

export async function claimPairingForResponseAsync(params: Parameters<typeof claimPairingForResponse>[0]): Promise<ReturnType<typeof claimPairingForResponse>> {
  const claimed = await claimPairingCodeAsync({ workspace: params.workspace, code: params.code,
    pairingTtlMs: Math.max(60, params.ttlSeconds ?? 10 * 60) * 1000 });
  return pairingClaimForResponse(params, claimed);
}

export function pairingCookieValid(workspace: string, rawCookieHeader: string | undefined): boolean {
  const token = pairingTokenFromCookie(rawCookieHeader);
  if (!token) {
    return false;
  }
  return verifyPairingToken({
    workspace,
    token
  }).ok;
}
