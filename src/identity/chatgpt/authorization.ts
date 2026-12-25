import { createHash, randomBytes } from "node:crypto";
import { oneTimeReturn } from "../oneTimeReturn.js";
import { issuedClientId, type Registration } from "./registration.js";

export const CHATGPT_API = "https://api.openai.com/v1";
export const OPENAI_ISSUER = "https://auth.openai.com";
export const AUTHORIZE = OPENAI_ISSUER + "/api/accounts/authorize";
export const TOKEN = OPENAI_ISSUER + "/api/accounts/oauth/token";
export const JWKS = OPENAI_ISSUER + "/.well-known/jwks.json";
export const REVOKE = OPENAI_ISSUER + "/api/accounts/oauth/revoke";
const opaque = () => randomBytes(32).toString("base64url");

type Code = { code: string; clientId: string; redirect: string; verifier: string; nonce: string };

/** The dedicated listener accepts one browser redirect. A fresh authenticated Studio request redeems the code. */
export async function authorizeChatGPT(host: string, previous?: Registration) {
  const nonce = opaque(), verifier = opaque();
  const { address, state, close, take } = await oneTimeReturn<Code>({ host: "127.0.0.1", path: "/auth/callback",
    done: "Return to AMC to finish connecting ChatGPT. You may close this tab.",
    accept(code, query, redirect) {
      const client = issuedClientId.safeParse(query.get("client_id") ?? previous?.clientId);
      if (query.getAll("client_id").length > 1 || !client.success || (previous && client.data !== previous.clientId) ||
          (query.has("iss") && (query.getAll("iss").length !== 1 || query.get("iss") !== OPENAI_ISSUER))) return null;
      return { code, verifier, nonce, redirect, clientId: client.data };
    } });
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    response_type: "code", client_id: previous?.clientId ?? "dynamic_agent_client",
    ...(previous ? {} : { agent_name_hint: "Agent Maturity Compass" }), ext_agent_host_id: host,
    redirect_uri: address, scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    resource: CHATGPT_API, state, nonce, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url")
  }).toString();
  return { authorizeUrl: url.href, close, take };
}
