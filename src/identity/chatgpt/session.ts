import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertManagedDirectModel } from "../../managed/managedFloor.js";
import { loadManagedState } from "../../managed/managedPolicy.js";
import { checkEgress, residencyFetch } from "../../residency/checkEgress.js";
import { sha256Hex } from "../../utils/hash.js";
import { readBoundedResponseText } from "../../utils/readBoundedResponseText.js";
import { oidcFetchJson, verifyJwtIdToken } from "../oidc/jwtVerify.js";
import { AUTHORIZE, authorizeChatGPT, CHATGPT_API, JWKS, OPENAI_ISSUER, REVOKE, TOKEN } from "./authorization.js";
import { registrationFor } from "./registration.js";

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
type Token = { client: string; access: string; refresh: string; expires: number; id: string };
type Pending = { auth: Awaited<ReturnType<typeof authorizeChatGPT>>; profile: ReturnType<typeof registrationFor>; fresh: boolean };
type Phase = "disconnected" | "waiting" | "denied" | "expired" | "failed" | "connected" | "unavailable";
type Status = { state: Phase; authorizeUrl?: string; models?: Choice[]; revoked?: boolean };
export type ConnectionAction = "begin" | "different" | "status" | "models" | "disconnect";
export type OwnerScope = { workspace: string; principalId: string; session: string };

const allowed = (scope: string) => scope.split(/\s+/).includes(direct);
const key = (scope: OwnerScope) => sha256Hex(JSON.stringify([scope.workspace, scope.principalId, scope.session]));
function permit(workspace: string, url: string) {
  assertManagedDirectModel(loadManagedState(), { providerId: "chatgpt", model: null, url, listing: true });
  checkEgress({ workspace, channel: "provider", url, providerId: "chatgpt" });
}

async function revoke(workspace: string, client: string, refresh: string) {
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

/** A short, local, per-owner and per-Studio-session authorization. Only the host and registration survive sign-out. */
class ChatGPTSession {
  private pending?: Pending;
  private active?: Token;
  private catalog?: { items: Choice[]; until: number };
  private timer?: NodeJS.Timeout;
  private state: Phase = "disconnected";
  // Consume codes and rotate refresh tokens only once even when two tabs ask together.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly workspace: string, private readonly principal: string, private readonly sessionKey: string) {}

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
  private expire(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.serialize(async () => {
        if (connections.get(this.sessionKey) === this) await this.close();
      });
    }, ms).unref();
  }
  private async close(): Promise<Status> {
    clearTimeout(this.timer);
    this.pending?.auth.close();
    this.pending = undefined;
    const current = this.active;
    this.active = undefined;
    this.state = "disconnected";
    this.catalog = undefined;
    if (connections.get(this.sessionKey) === this) connections.delete(this.sessionKey);
    return { state: this.state, ...(current ? { revoked: await revoke(this.workspace, current.client, current.refresh) } : {}) };
  }
  private async begin(fresh: boolean): Promise<Status> {
    if (this.active) throw new Error("Disconnect first");
    this.pending?.auth.close();
    this.pending = undefined;
    this.expire(6 * 60_000);
    permit(this.workspace, AUTHORIZE);
    const profile = registrationFor(this.workspace, this.principal);
    const auth = await authorizeChatGPT(profile.host, fresh ? undefined : profile.saved);
    this.pending = { auth, profile, fresh };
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
    this.state = "failed";
    try {
      assertCurrent();
      permit(this.workspace, TOKEN);
      const form = new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier,
        client_id: clientId, redirect_uri: redirect, resource: CHATGPT_API });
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
      this.active = { client: clientId, access: pair.access_token, refresh: pair.refresh_token,
        expires: Date.now() + pair.expires_in * 1000, id: randomUUID() };
      unused = undefined;
      this.state = "connected";
      this.expire(60 * 60_000);
    } catch { /* Never surface an authorization URL, code, body, token, JWT claims or identity error. */ }
    finally { if (unused) await revoke(this.workspace, clientId, unused); }
  }

  private async current(): Promise<Token> {
    const token = this.active;
    if (!token || this.state !== "connected") throw new Error("Reconnect");
    if (token.expires > Date.now() + 90_000) return token;
    try {
      permit(this.workspace, TOKEN);
      const form = new URLSearchParams({ grant_type: "refresh_token", client_id: token.client, refresh_token: token.refresh, resource: CHATGPT_API });
      const pair = credentials.parse(await oidcFetchJson(TOKEN, { method: "POST", form }));
      this.active = { ...token, access: pair.access_token, refresh: pair.refresh_token ?? token.refresh, expires: Date.now() + pair.expires_in * 1000 };
      if (pair.scope !== undefined && !allowed(pair.scope)) throw new Error("Plan access changed");
      return this.active;
    } catch {
      throw new ChatGPTSessionEnded(await this.close());
    }
  }

  private async list(): Promise<Choice[]> {
    const token = await this.current();
    const url = CHATGPT_API + "/models";
    assertManagedDirectModel(loadManagedState(), { providerId: "chatgpt", model: null, url, listing: true });
    const response = await residencyFetch(this.workspace, "provider", url, { headers: { authorization: "Bearer " + token.access, accept: "application/json" },
      redirect: "error", signal: AbortSignal.timeout(10_000) }, { providerId: "chatgpt" });
    if (!response.ok) { await response.body?.cancel(); throw new Error("Models unavailable"); }
    const body = JSON.parse(await readBoundedResponseText(response, 4 * 1024 * 1024, { missing: "Missing", overflow: "Too large" }));
    const rows = z.array(z.unknown()).max(4096).parse(body.models);
    const items = rows.flatMap(row => {
      const parsed = model.safeParse(row);
      return parsed.success ? [{ id: parsed.data.slug, name: parsed.data.display_name }] : [];
    }).slice(0, 256);
    this.catalog = { items, until: Date.now() + 15 * 60_000 };
    return items;
  }

  action(action: ConnectionAction, assertCurrent: () => void): Promise<Status> {
    return this.serialize(async () => {
      assertCurrent();
      if (connections.get(this.sessionKey) !== this) return { state: "disconnected" };
      if (action === "disconnect") return this.close();
      if (action === "begin" || action === "different") return this.begin(action === "different");
      if (action === "status") await this.finish(assertCurrent);
      const models = action === "models" && this.active ? await this.list() : undefined;
      return { state: this.state, ...(models ? { models } : {}) };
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
      if (this.binding(modelId) !== id) throw new Error("Connection changed");
      const token = await this.current();
      assertCurrent();
      return token.access;
    });
  }
}

export function chatGPTAction(scope: OwnerScope, action: ConnectionAction, assertCurrent: () => void): Promise<Status> {
  const id = key(scope);
  let session = connections.get(id);
  if (!session && (action === "begin" || action === "different")) {
    if (connections.size >= 16) throw new Error("Close another connection");
    session = new ChatGPTSession(scope.workspace, scope.principalId, id);
    connections.set(id, session);
  }
  if (!session) return Promise.resolve({ state: "disconnected" });
  return session.action(action, assertCurrent).catch(error => {
    if (error instanceof ChatGPTSessionEnded) return error.status;
    throw error;
  });
}
/** Close owned callback listeners and release renewable credentials on Studio logout or shutdown. */
export async function endChatGPTConnections(workspace: string, owner?: Pick<OwnerScope, "principalId" | "session">) {
  const targets = owner ? [connections.get(key({ workspace, ...owner }))] :
    [...connections.values()].filter(connection => connection.workspace === workspace);
  const results = await Promise.all(targets.map(connection => connection?.action("disconnect", () => {})));
  return results.some(result => result?.revoked === false) ? { chatGPTRevoked: false } : {};
}

export function chatGPTConnection(scope: OwnerScope) {
  const connection = connections.get(key(scope));
  if (!connection) throw new Error("Reconnect");
  return connection;
}
