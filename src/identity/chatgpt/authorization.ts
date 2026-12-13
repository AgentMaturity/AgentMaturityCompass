import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { issuedClientId, type Registration } from "./registration.js";

export const CHATGPT_API = "https://api.openai.com/v1";
export const OPENAI_ISSUER = "https://auth.openai.com";
export const AUTHORIZE = OPENAI_ISSUER + "/api/accounts/authorize";
export const TOKEN = OPENAI_ISSUER + "/api/accounts/oauth/token";
export const JWKS = OPENAI_ISSUER + "/.well-known/jwks.json";
export const REVOKE = OPENAI_ISSUER + "/api/accounts/oauth/revoke";
const callbackPath = "/auth/callback";
const opaque = () => randomBytes(32).toString("base64url");
const lifetime = 5 * 60_000;

type Code = { code: string; clientId: string; redirect: string; verifier: string; nonce: string };
type Outcome = { state: "waiting" | "denied" | "expired" | "failed" } | { state: "received"; grant: Code };

/** The dedicated listener accepts one browser redirect. A fresh authenticated Studio request redeems the code. */
export async function authorizeChatGPT(host: string, previous?: Registration) {
  const state = opaque(), nonce = opaque(), verifier = opaque();
  const expires = Date.now() + lifetime;
  let outcome: Outcome = { state: "waiting" };
  let redirect: URL;
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000, keepAliveTimeout: 1_000 }, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Connection", "close");
    const reject = () => { res.statusCode = 400; res.end("This sign-in link is invalid or expired. Return to AMC and try again."); };
    if (outcome.state !== "waiting" || Date.now() >= expires || req.method !== "GET" || req.socket.remoteAddress !== "127.0.0.1" ||
        req.headers.host !== redirect.host || !req.url?.startsWith(callbackPath + "?") || req.url.length > 8192) return reject();
    const query = new URLSearchParams(req.url.slice(callbackPath.length + 1));
    const returned = Buffer.from(query.get("state") ?? "");
    if (query.getAll("state").length !== 1 || returned.length !== state.length || !timingSafeEqual(Buffer.from(state), returned)) return reject();
    // A matching state is consumed on success, provider denial or malformed response.
    outcome = { state: "failed" };
    server.close();
    if (query.has("error")) {
      if (query.get("error") === "access_denied") outcome = { state: "denied" };
      res.end("Sign-in was cancelled. Return to AMC to choose another connection.");
      return;
    }
    const code = query.get("code");
    const client = issuedClientId.safeParse(query.get("client_id") ?? previous?.clientId);
    if (!code || !/^[!-~]{1,4096}$/.test(code) || query.getAll("code").length !== 1 || query.getAll("client_id").length > 1 ||
        !client.success || (previous && client.data !== previous.clientId) ||
        (query.has("iss") && (query.getAll("iss").length !== 1 || query.get("iss") !== OPENAI_ISSUER))) return reject();
    outcome = { state: "received", grant: { code, verifier, nonce, redirect: redirect.href, clientId: client.data } };
    res.end("Return to AMC to finish connecting ChatGPT. You may close this tab.");
  });
  server.maxConnections = 8;
  server.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  redirect = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}${callbackPath}`);
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    response_type: "code", client_id: previous?.clientId ?? "dynamic_agent_client",
    ...(previous ? {} : { agent_name_hint: "Agent Maturity Compass" }), ext_agent_host_id: host,
    redirect_uri: redirect.href, scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    resource: CHATGPT_API, state, nonce, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url")
  }).toString();
  const close = () => {
    clearTimeout(timer);
    outcome = { state: "expired" };
    if (server.listening) server.close();
    server.closeAllConnections();
  };
  const timer = setTimeout(close, lifetime).unref();
  return { authorizeUrl: url.href, close, take(): Outcome {
    if (Date.now() >= expires) close();
    const current = outcome;
    if (current.state !== "waiting") {
      clearTimeout(timer);
      outcome = { state: "expired" };
    }
    return current;
  } };
}
