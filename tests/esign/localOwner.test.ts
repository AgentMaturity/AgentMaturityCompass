/** The owner's password once more, for a step that is not a signature: skills, and bringing things from another program. */
import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setUserRoles } from "../../src/auth/authApi.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { StepRefusal } from "../../src/studio/localOwner.js";
import { createSigningThrottle, type SigningThrottle } from "../../src/studio/loginThrottle.js";
import { localOwner } from "../../src/studio/studioEsignRoutes.js";
import { makeFixture, OWNER_PASSWORD, type EsignFixture } from "./esignHarness.js";

let fx: EsignFixture, throttle: SigningThrottle;
beforeEach(() => { fx = makeFixture(); throttle = createSigningThrottle(); });
afterEach(() => { fx.cleanup(); vi.unstubAllEnvs(); });

interface Way { who?: "owner" | "approver"; isAdmin?: boolean; source?: "LOCAL_USER" | "WORKSPACE_ROUTER"; from?: string; https?: boolean }
/** The person behind one request, asked the way Studio asks it: with the cookie of a real session. */
function owner({ who = "owner", isAdmin = false, source = "LOCAL_USER", from = "127.0.0.1", https = false }: Way = {}) {
  const person = fx[who];
  const req = { headers: { cookie: `amc_session=${person.token}`, ...(https ? { "x-forwarded-proto": "https" } : {}) }, socket: { localAddress: "127.0.0.1" } } as unknown as IncomingMessage;
  return localOwner({ req, workspace: fx.workspace, clientIp: from, signingThrottle: throttle, trustForwarded: https,
    auth: { isAdmin, agentId: null, userId: isAdmin ? null : person.userId, ...(isAdmin ? {} : { sessionAuthSource: source }) } });
}
const about = { about: "skill letter", nothing: "Nothing was changed." };
const refusal = async (password: string, way?: Way): Promise<StepRefusal> => {
  try { await owner(way)!.confirm(password, about); } catch (error) { return error as StepRefusal; }
  throw new Error("The password was accepted.");
};
function rows(): string[] {
  const ledger = openLedger(fx.workspace, { readonly: true });
  try { return ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[]; } finally { ledger.close(); }
}

describe("the owner of this computer", () => {
  test("is a person who signed in here with the role of an owner, and nobody else", () => {
    expect(owner()).toMatchObject({ userId: fx.owner.userId, username: fx.owner.username });
    expect(owner({ who: "approver" })).toBeNull();
    expect(owner({ isAdmin: true })).toBeNull();
    expect(owner({ source: "WORKSPACE_ROUTER" })).toBeNull();
  });

  test("confirms with their own password only, and a wrong one is written down without it", async () => {
    await expect(owner()!.confirm(OWNER_PASSWORD, about)).resolves.toBeUndefined();
    const guess = "not-the-password-1";
    expect(await refusal(guess)).toMatchObject({ status: 403, code: "PASSWORD_WRONG", message: "That is not your password. Nothing was changed." });
    const written = rows();
    expect(written.filter(row => row.includes("OWNER_REAUTH_FAILED"))).toEqual([expect.stringContaining("\"attempt\":1")]);
    expect(written.join("\n")).not.toContain(guess);
    expect(written.join("\n")).not.toContain("ESIGN_REAUTH_FAILED");
  });

  test("checks the account again when an owner lost the role after signing in", async () => {
    const decision = owner()!;
    setUserRoles({ workspace: fx.workspace, username: fx.second.username, roles: ["OWNER"] });
    setUserRoles({ workspace: fx.workspace, username: fx.owner.username, roles: ["APPROVER"] });
    await expect(decision.confirm(OWNER_PASSWORD, about)).rejects.toMatchObject({ status: 403, code: "ACCOUNT_NEEDED" });
    expect(rows().some(row => row.includes("OWNER_REAUTH_FAILED"))).toBe(false);
  });

  test("gets five tries, and signing counts in the same tries", async () => {
    for (let tries = 0; tries < 5; tries++) expect((await refusal(`wrong-password-${tries}`)).code).toBe("PASSWORD_WRONG");
    const late = await refusal(OWNER_PASSWORD);
    expect(late).toMatchObject({ status: 429, code: "TOO_MANY_TRIES", message: "Too many wrong passwords. Wait 15 minutes, then try again. Nothing was changed." });
    expect(late.retryAfterSeconds).toBeGreaterThan(600);
    expect(throttle.check(fx.owner.userId, "another session")).toMatchObject({ allowed: true });
    expect(rows().filter(row => row.includes("HUMAN_LOGIN_THROTTLED"))).toHaveLength(1);
  });

  test("never sends the password over a network where others can read it", async () => {
    expect(await refusal(OWNER_PASSWORD, { from: "192.168.1.20" })).toMatchObject({ status: 403, code: "PASSWORD_NOT_PRIVATE",
      message: "Others in your network could read your password here. Open AMC on the computer where it runs, or through HTTPS. Nothing was changed." });
    await expect(owner({ from: "192.168.1.20", https: true })!.confirm(OWNER_PASSWORD, about)).resolves.toBeUndefined();
  });
});
