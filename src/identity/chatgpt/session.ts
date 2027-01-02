import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertManagedDirectModel } from "../../managed/managedFloor.js";
import { loadManagedState } from "../../managed/managedPolicy.js";
import { checkEgress, residencyFetch } from "../../residency/checkEgress.js";
import { sha256Hex } from "../../utils/hash.js";
import { readBoundedResponseText } from "../../utils/readBoundedResponseText.js";
import { noWayOut } from "../../net/networkFailure.js";
import { oidcFetchJson, verifyJwtIdToken } from "../oidc/jwtVerify.js";
import { AUTHORIZE, authorizeChatGPT, CHATGPT_API, JWKS, OPENAI_ISSUER, REVOKE, TOKEN } from "./authorization.js";
import { CredentialVaultLockedError } from "../../credentials/credentialsVault.js";
import { LocalCredentialsService } from "../../credentials/localCredentialsService.js";
import { regulatedLeaseProfile } from "../../leases/regulatedProfile.js";
import { a4FloorFor, loadVerifiedApprovalPolicy } from "../../approvals/approvalPolicyEngine.js";
import { ControlFileLockError } from "../../lifecycle/controlFileLock.js";
import { ownerKey, signInStore, SignInRequired, storeFault, TryLater, type KeptSignIn, type OpenStore } from "./keptSignIn.js";
import { OAuthRefusal } from "../oidc/jwtVerify.js";
import { registrationFor } from "./registration.js";
import { studioProxyProblem } from "../../studio/firmProxy.js";

const direct = "chatgpt.tokens.use.direct";
const bearer = z.string().regex(/^[!-~]{8,16384}$/);
const credentials = z.object({
  access_token: bearer, token_type: z.string().regex(/^bearer$/i), expires_in: z.number().int().positive().max(31_536_000),
  scope: z.string().max(4096).optional(), refresh_token: bearer.optional()
});
const initial = credentials.extend({ id_token: bearer, scope: z.string().max(4096), refresh_token: bearer });
const model = z.object({ visibility: z.literal("list"), slug: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,199}$/),
  display_name: z.string().min(1).max(180) });
type Choice = { id: string; name: string };
const hour = 3600_000;
const thirtyDays = 30 * 24 * hour;
type Token = { entry: KeptSignIn; access: string; expires: number; started: number; id: string; saved: boolean; until: number; notice?: string };
type Pending = { auth: Awaited<ReturnType<typeof authorizeChatGPT>>; profile: ReturnType<typeof registrationFor>; fresh: boolean; keep: boolean };
type Phase = "disconnected" | "waiting" | "denied" | "expired" | "failed" | "connected" | "unavailable";
type Status = { state: Phase; authorizeUrl?: string; models?: Choice[]; revoked?: boolean; expiresAt?: number; renews?: boolean; notice?: string };
export type ConnectionAction = "begin" | "different" | "status" | "models" | "disconnect";
export type OwnerScope = { workspace: string; principalId: string; session: string; openStore?: OpenStore };

const allowed = (scope: string) => scope.split(/\s+/).includes(direct);
const key = (scope: OwnerScope) => ownerKey(scope.workspace, scope.principalId);
const defaultStore = (workspace: string): OpenStore => () => new LocalCredentialsService({ projectDir: null, workspace, includeDotenv: false, watch: false });
const regulatedNotice = "This workspace does not keep sign-ins. You sign in again after one hour.";
const closedStoreNotice = "AMC could not open its key store. An older sign-in may still be in it. Disconnect once more when the store opens.";
const memoryNotice = "AMC could not save this sign-in. It lasts at most one hour.";
function regulated(workspace: string): boolean {
  try {
    const result = loadVerifiedApprovalPolicy(workspace);
    return !result.policy || a4FloorFor(result.policy).regulated === true || regulatedLeaseProfile(workspace).regulated;
  } catch { return true; }
}
function permit(workspace: string, url: string) {
  assertManagedDirectModel(loadManagedState(), { providerId: "chatgpt", model: null, url, listing: true });
  checkEgress({ workspace, channel: "provider", url, providerId: "chatgpt" });
}

/** Asked before the sign-in and each renewal: neither goes around the proxy of a firm. */
function assertProxyUsable(workspace: string) {
  const problem = studioProxyProblem(workspace, process.env, "chatgpt");
  if (problem !== null) throw new TryLater(problem);
}

async function revoke(workspace: string, client: string, refresh: string) {
  if (studioProxyProblem(workspace, process.env, "chatgpt") !== null) return false; // the sign-in still ends on this computer
  const body = new URLSearchParams({ token: refresh, token_type_hint: "refresh_token", client_id: client });
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(350);
    try {
      assertManagedDirectModel(loadManagedState(), { providerId: "chatgpt", model: null, url: REVOKE, listing: true });
      const response = await residencyFetch(workspace, "provider", REVOKE, { method: "POST", body, redirect: "error",
        signal: AbortSignal.timeout(5_000) }, { providerId: "chatgpt" });
      await response.body?.cancel();
      if (response.status < 500) return response.status === 200;
    } catch { /* Stop local use even when remote revocation cannot be confirmed. */ }
  }
  return false;
}

const connections = new Map<string, ChatGPTSession>();

export class ChatGPTSessionEnded extends Error {
  constructor(readonly status: Status) {
    super(status.revoked === false ? "Disconnected locally. OpenAI did not confirm revocation. Disconnect AMC in ChatGPT settings." :
      "Plan access ended. Sign in to ChatGPT and review the task again.");
  }
}

/** Only renewable grants survive a Studio restart. The access token never goes into the store. */
class ChatGPTSession {
  private pending?: Pending;
  private active?: Token;
  private catalog?: { items: Choice[]; until: number };
  private timer?: NodeJS.Timeout;
  private state: Phase = "disconnected";
  /** Why the sign-in did not reach OpenAI, when the proxy or a certificate stood in the way. */
  private why: string | null = null;
  // Consume codes and rotate refresh tokens only once even when two tabs ask together.
  private queue: Promise<unknown> = Promise.resolve();

  private readonly store: ReturnType<typeof signInStore>;
  constructor(readonly workspace: string, private readonly principal: string, private readonly sessionKey: string, open: OpenStore) {
    this.store = signInStore(workspace, principal, open);
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
  private expire(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.serialize(async () => {
        if (connections.get(this.sessionKey) === this) await this.close(false);
      });
    }, ms).unref();
  }
  private async close(disconnect: boolean): Promise<Status> {
    const current = this.active, waiting = this.pending !== undefined;
    let stored: KeptSignIn | null = null, fault: TryLater | undefined;
    if (disconnect) try { stored = await this.store.take(); } catch (error) { fault = storeFault(error); }
    // A store that stays closed must not keep this run signed in, nor the grant alive at OpenAI.
    clearTimeout(this.timer);
    this.pending?.auth.close();
    this.pending = undefined;
    this.active = undefined;
    this.state = "disconnected";
    this.catalog = undefined;
    if (connections.get(this.sessionKey) === this) connections.delete(this.sessionKey);
    if (fault && !current && !waiting) throw fault;
    const grants = [stored, current && (!current.saved || (disconnect && !stored)) ? current.entry : null].filter(grant => grant !== null);
    const ended: Status = { state: this.state, ...(fault ? { notice: closedStoreNotice } : {}) };
    if (!grants.length) return ended;
    const revoked = await Promise.all(grants.map(grant => revoke(this.workspace, grant.clientId, grant.refreshToken)));
    return { ...ended, revoked: revoked.every(Boolean) };
  }
  private async begin(fresh: boolean, keep: boolean): Promise<Status> {
    if (this.active) throw new Error("Disconnect first");
    assertProxyUsable(this.workspace);
    this.pending?.auth.close();
    this.pending = undefined;
    this.expire(6 * 60_000);
    permit(this.workspace, AUTHORIZE);
    const profile = registrationFor(this.workspace, this.principal);
    const auth = await authorizeChatGPT(profile.host, fresh ? undefined : profile.saved);
    this.pending = { auth, profile, fresh, keep };
    this.state = "waiting";
    return { state: this.state, authorizeUrl: auth.authorizeUrl };
  }
  private async finish(assertCurrent: () => void) {
    const pending = this.pending;
    if (!pending) return;
    const outcome = pending.auth.take();
    if (outcome.state === "waiting") return;
    this.pending = undefined;
    if (outcome.state !== "received") { this.state = outcome.state; return; }
    const { code, clientId, verifier, nonce, redirect } = outcome.grant;
    let unused: string | undefined;
    this.state = "failed"; this.why = null;
    try {
      assertCurrent();
      permit(this.workspace, TOKEN);
      const form = new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier,
        client_id: clientId, redirect_uri: redirect, resource: CHATGPT_API });
      const started = Date.now();
      const pair = initial.parse(await oidcFetchJson(TOKEN, { method: "POST", form }));
      unused = pair.refresh_token;
      permit(this.workspace, JWKS);
      const id = await verifyJwtIdToken({ issuer: OPENAI_ISSUER, audience: clientId, token: pair.id_token, nonce, jwksUri: JWKS, clockSkewSeconds: 0 });
      if (!id.ok || typeof id.claims.sub !== "string") return;
      const subjectHash = sha256Hex(id.claims.sub);
      if (!pending.fresh && pending.profile.saved && pending.profile.saved.subjectHash !== subjectHash) return;
      assertCurrent();
      if (!allowed(pair.scope)) { this.state = "unavailable"; return; }
      pending.profile.save({ clientId, subjectHash });
      const entry: KeptSignIn = { v: 1, clientId, subjectHash, refreshToken: pair.refresh_token, renewedAt: started };
      let notice: string | undefined, saved = false;
      if (pending.keep) {
        if (regulated(this.workspace)) notice = regulatedNotice;
        else try { await this.store.save(entry); saved = true; }
        catch (error) {
          if (error instanceof SignInRequired) return;
          notice = error instanceof CredentialVaultLockedError ? error.words : memoryNotice;
        }
      }
      const until = started + (saved ? thirtyDays : hour);
      this.active = { entry, started, access: pair.access_token, expires: started + Math.min(hour, pair.expires_in * 1000),
        id: randomUUID(), saved, until, ...(notice ? { notice } : {}) };
      unused = undefined;
      this.state = "connected";
      this.expire(hour);
    } catch (error) { this.why = noWayOut(error); /* Never surface an authorization URL, code, body, token, JWT claims or identity error. */ }
    finally { if (unused) await revoke(this.workspace, clientId, unused); }
  }

  private async restore(): Promise<void> {
    if (this.pending || (this.active && !this.active.saved)) return;
    if (regulated(this.workspace)) {
      if (this.active?.saved) { this.active = undefined; this.state = "disconnected"; this.catalog = undefined; }
      return;
    }
    let entry: KeptSignIn | null;
    try { entry = await this.store.read(); }
    catch (error) {
      // With nothing to go on from, a store that cannot be read only means that the next sign-in will not be kept.
      if (this.active || error instanceof ControlFileLockError) throw storeFault(error);
      return;
    }
    if (!entry) {
      if (this.active) { this.active = undefined; this.catalog = undefined; this.state = "disconnected"; }
      return;
    }
    if (entry.refreshToken === this.active?.entry.refreshToken) return;
    this.catalog = undefined;
    this.active = { entry, started: 0, expires: 0, access: "", saved: true, until: entry.renewedAt + thirtyDays, id: randomUUID() };
    this.state = "connected";
    this.expire(hour);
  }

  private async current(): Promise<Token> {
    const token = this.active, now = Date.now();
    if (!token || this.state !== "connected") throw new SignInRequired();
    if (!token.saved && now >= token.until) throw new ChatGPTSessionEnded(await this.close(false));
    if (token.access && now >= token.started && token.expires - now >= 50 * 60_000) return token;
    assertProxyUsable(this.workspace);
    const exchange = async (entry: KeptSignIn) => {
      permit(this.workspace, TOKEN);
      const form = new URLSearchParams({ grant_type: "refresh_token", client_id: entry.clientId, refresh_token: entry.refreshToken, resource: CHATGPT_API });
      return credentials.extend({ refresh_token: bearer }).parse(await oidcFetchJson(TOKEN, { method: "POST", form, oauthErrors: true }));
    };
    try {
      const started = Date.now();
      const update = token.saved ? await this.store.renew(token.entry, exchange)
        : { pair: await exchange(token.entry), started, saved: false, entry: token.entry };
      const { pair, saved } = update;
      const until = saved ? update.started + thirtyDays : token.saved ? update.started + hour : token.until;
      this.active = { ...token, entry: { ...update.entry, refreshToken: pair.refresh_token }, access: pair.access_token,
        expires: update.started + Math.min(hour, pair.expires_in * 1000), started: update.started, saved, until,
        ...(token.saved && !saved ? { notice: memoryNotice } : {}) };
      if (saved || token.saved) this.expire(hour);
      if (pair.scope !== undefined && !allowed(pair.scope)) throw new ChatGPTSessionEnded(await this.close(true));
      return this.active;
    } catch (error) {
      if (error instanceof ChatGPTSessionEnded) throw error;
      if (error instanceof SignInRequired || (error instanceof OAuthRefusal && error.status < 500 && error.code)) {
        if (error instanceof SignInRequired ? error.forgetClient : error.code === "invalid_client")
          registrationFor(this.workspace, this.principal).forget();
        this.active = undefined;
        await this.close(false);
        throw new SignInRequired();
      }
      throw error instanceof TryLater ? error : new TryLater(noWayOut(error) ?? undefined);
    }
  }

  private async list(): Promise<Choice[]> {
    const token = await this.current();
    const url = CHATGPT_API + "/models";
    assertManagedDirectModel(loadManagedState(), { providerId: "chatgpt", model: null, url, listing: true });
    const response = await residencyFetch(this.workspace, "provider", url, { headers: { authorization: "Bearer " + token.access, accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(10_000) }, { providerId: "chatgpt" });
    if (!response.ok) { await response.body?.cancel(); if (response.status === 401) this.forget(); throw new TryLater(); }
    const body = JSON.parse(await readBoundedResponseText(response, 4 * 1024 * 1024, { missing: "Missing", overflow: "Too large" }));
    const rows = z.array(z.unknown()).max(4096).parse(body.models);
    const items = rows.flatMap(row => {
      const parsed = model.safeParse(row);
      return parsed.success ? [{ id: parsed.data.slug, name: parsed.data.display_name }] : [];
    }).slice(0, 256);
    this.catalog = { items, until: Date.now() + 15 * 60_000 };
    return items;
  }

  action(action: ConnectionAction | "peek" | "logout", assertCurrent: () => void, keep = false): Promise<Status> {
    return this.serialize(async () => {
      assertCurrent();
      if (connections.get(this.sessionKey) !== this) return { state: "disconnected" };
      if (action === "disconnect" || action === "logout") return this.close(action === "disconnect");
      await this.restore();
      assertCurrent();
      if (action === "begin" || action === "different") return this.begin(action === "different", keep);
      if (action === "status") await this.finish(assertCurrent);
      const token = this.active;
      if (!token) {
        if (!this.pending && this.state === "disconnected") connections.delete(this.sessionKey);
        return { state: this.state, ...(this.state === "failed" && this.why !== null ? { notice: this.why } : {}) };
      }
      const models = action === "models" ? await this.list().catch(error => {
        if (error instanceof ChatGPTSessionEnded || error instanceof SignInRequired || error instanceof TryLater) throw error;
        throw new TryLater(noWayOut(error) ?? undefined);
      }) : this.models();
      const current = this.active!;
      return { state: "connected", expiresAt: current.until, renews: current.saved,
        ...(current.notice ? { notice: current.notice } : {}), ...(models ? { models } : {}) };
    });
  }

  models(): Choice[] | undefined { return this.catalog && this.catalog.until > Date.now() ? this.catalog.items : undefined; }
  forget(): void { if (this.active) this.active = { ...this.active, expires: 0, access: "" }; }

  open(modelId: string, assertCurrent: () => void): Promise<{ secret: string; usableForMs: number }> {
    return this.serialize(async () => {
      assertCurrent();
      await this.restore();
      if (!this.active || connections.get(this.sessionKey) !== this) throw new SignInRequired();
      const cached = this.models();
      if (!cached) await this.list();
      this.binding(modelId);
      const token = cached ? await this.current() : this.active;
      assertCurrent();
      const usableForMs = Math.min(token.until, token.expires) - Date.now();
      if (usableForMs <= 60_000 || Date.now() < token.started) throw new SignInRequired();
      return { secret: token.access, usableForMs };
    });
  }

  binding(modelId: string) {
    if (!this.active || this.state !== "connected" || !this.catalog || this.catalog.until <= Date.now() ||
        !this.catalog.items.some(item => item.id === modelId)) throw new Error("Select an available model");
    return this.active.id;
  }
  grant(modelId: string, id: string, assertCurrent: () => void) {
    return this.serialize(async () => {
      assertCurrent();
      await this.restore();
      if (this.binding(modelId) !== id) throw new Error("Connection changed");
      const token = await this.current();
      assertCurrent();
      return token.access;
    });
  }
}

export function chatGPTAction(scope: OwnerScope, action: ConnectionAction | "peek", assertCurrent: () => void, keep = false): Promise<Status> {
  const id = key(scope);
  let session = connections.get(id);
  if (!session) {
    if (connections.size >= 16) throw new Error("Close another connection");
    session = new ChatGPTSession(scope.workspace, scope.principalId, id, scope.openStore ?? defaultStore(scope.workspace));
    connections.set(id, session);
  }
  return session.action(action, assertCurrent, keep).catch(error => {
    if (error instanceof ChatGPTSessionEnded) return error.status;
    throw error;
  });
}
/** Close owned callback listeners and release renewable credentials on Studio logout or shutdown. */
export async function endChatGPTConnections(workspace: string, owner?: Pick<OwnerScope, "principalId" | "session">) {
  const targets = owner ? [connections.get(key({ workspace, ...owner }))] :
    [...connections.values()].filter(connection => connection.workspace === workspace);
  const results = await Promise.all(targets.map(connection => connection?.action("logout", () => {})));
  return results.some(result => result?.revoked === false) ? { chatGPTRevoked: false } : {};
}

export function chatGPTConnection(scope: OwnerScope): ChatGPTSession {
  const connection = connections.get(key(scope));
  if (!connection) throw new Error("Reconnect");
  return connection;
}

const removalNotice = "AMC could not open its key store. If this person signed in to ChatGPT here, disconnect AMC in their ChatGPT settings.";
/** Account revocation is authoritative even when this computer cannot open the encrypted store. */
export async function removePlanSignIn(workspace: string, userId: string, openStore: OpenStore = defaultStore(workspace)): Promise<string | undefined> {
  const scope = { workspace, principalId: "session:LOCAL_USER:" + userId, session: "", openStore };
  try {
    const result = await chatGPTAction(scope, "disconnect", () => {});
    if (result.revoked === false) return "OpenAI did not confirm removal. Disconnect AMC in ChatGPT settings.";
    return result.notice && removalNotice;
  } catch { return removalNotice; }
}
