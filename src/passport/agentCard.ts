import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { isIP } from "node:net";
import jcs from "canonicalize";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { signingKeyIdentity } from "../keys/algorithmPolicy.js";
import { sha256Hex } from "../utils/hash.js";
import { cardEvidence, requireCardOwner } from "./cardEvidence.js";
import { signedPassportRevocation } from "./passportRevocationList.js";

const path = "/.well-known/agent-card.json";
const extension = "urn:amc:agent-evidence:v1";
const encode = (value: object) => Buffer.from(jcs(value)!).toString("base64url");

export interface CardOptions {
  file: string; bundle: string; endpoint: string; replayOrigin: string; name: string; port: number; approve?: string;
}

/** Only advertised addresses. The card server never makes a network call to them. */
function publicAddress(raw: string, origin: boolean) {
  const invalid = new Error("Use an HTTPS domain with no credentials, IP literal, query or fragment. Use only a domain for the replay origin.");
  if (raw.length > 300 || !/^https:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(raw)) throw invalid;
  const url = new URL(raw);
  const host = url.hostname;
  if (isIP(host) || !host.includes(".") || host.endsWith(".") || host.includes("..") ||
      /\.(local|localhost|internal)$/i.test(host) || (origin && url.pathname !== "/")) throw invalid;
  return origin ? url.origin : url.href;
}

function cardKey(workspace: string) {
  const key = signingKeyIdentity(getSigningPublicKeyPem(workspace, "artifact-seal"));
  if (key?.algorithm !== "ed25519") throw new Error("Signed agent discovery requires an Ed25519 artifact key.");
  return key;
}

function issue(workspace: string, preview: Awaited<ReturnType<typeof review>>, now: number) {
  const { keyId, publicKeyPem, card, evidence, expires } = preview;
  const privateKey = createPrivateKey(getSigningKey(workspace, "artifact-seal"));
  if (createPublicKey(privateKey).export({ type: "spki", format: "pem" }) !== publicKeyPem)
    throw new Error("The card key changed. Review publication again.");
  function jws(payload: object, typ: string) {
    const header = encode({ alg: "EdDSA", typ, kid: keyId });
    const data = header + "." + encode(payload);
    const signature = sign(null, Buffer.from(data, "ascii"), privateKey).toString("base64url");
    return { detached: { protected: header, signature }, compact: data + "." + signature };
  }
  const credential = jws({ iss: "urn:sha256:" + keyId, aud: card.supportedInterfaces[0]!.url,
    sub: card.name, iat: Math.floor(now / 1000), exp: Math.floor(expires / 1000), evidence }, "amc-agent-evidence+jwt").compact;
  const unsigned = { ...card, capabilities: { extensions: [{ uri: extension, params: { ...evidence, credential } }] } };
  return JSON.stringify({ ...unsigned, signatures: [jws(unsigned, "JOSE").detached] });
}

async function review(workspace: string, options: CardOptions) {
  const { name, port } = options;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u.test(name) || name !== name.trim())
    throw new Error("Use a short public display name, without private details.");
  if (!Number.isSafeInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) throw new Error("Use port 0 or 1024–65535.");
  const url = publicAddress(options.endpoint, false);
  const origin = publicAddress(options.replayOrigin, true);
  const { passportId, summary: evidence, expires: expiration } = await cardEvidence(workspace, options.file, options.bundle, origin);
  const { keyId, pem: publicKeyPem } = cardKey(workspace);
  const card = {
    name, version: "1.0", description: "Text agent declared by its operator. The signed summary covers one workspace diagnostic.",
    supportedInterfaces: [{ url, protocolBinding: "HTTP+JSON", protocolVersion: "1.0" }],
    defaultInputModes: ["text/plain"], defaultOutputModes: ["text/plain"],
    skills: [{ id: "text", name: "Text request", description: "Send a text request to the operator's agent.", tags: ["text"] }]
  };
  const facts = { card, evidence, keyId, publicKeyPem, port, expiration, extension, lifetimeSeconds: 3600 };
  return { ...facts, passportId, expires: Math.min(expiration, Date.now() + facts.lifetimeSeconds * 1000),
    reviewDigest: sha256Hex(jcs(facts)!) };
}

/** Explicit foreground process. Never register a public route on Studio, or serve either input file. */
export async function openPassportCard(workspace: string, options: CardOptions) {
  const args = { ...options };
  const preview = await review(workspace, args);
  const { passportId, expires, ...shown } = preview;
  if (args.approve === undefined) return { ...shown, phase: "review" as const };
  if (args.approve !== preview.reviewDigest) throw new Error("Review the current public summary before sharing.");
  const now = Date.now();
  const current = () => {
    requireCardOwner(workspace);
    if (Date.now() < now || Date.now() >= Math.floor(expires / 1000) * 1000 ||
        cardKey(workspace).keyId !== preview.keyId || signedPassportRevocation(workspace, passportId))
      throw new Error("The card is no longer available.");
  };
  current();
  const body = Buffer.from(issue(workspace, preview, now));
  const etag = '"' + sha256Hex(body) + '"';
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8_192 }, (request, response) => {
    response.setHeader("Cache-Control", "no-store, max-age=0");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (request.url !== path) return response.writeHead(404).end();
    if (request.method !== "GET" && request.method !== "HEAD") return response.writeHead(405, { Allow: "GET, HEAD" }).end();
    try { current(); } catch { return response.writeHead(404).end(); }
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": body.length,
      ETag: etag, "Last-Modified": new Date(now).toUTCString() });
    response.end(request.method === "GET" ? body : undefined);
  });
  server.maxConnections = 32;
  server.listen({ host: "127.0.0.1", port: args.port, exclusive: true });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") { server.close(); throw new Error("Could not open the local card endpoint."); }
  const timer = setTimeout(() => server.close(), Math.max(0, expires - Date.now()));
  server.once("close", () => clearTimeout(timer));
  const close = () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
  return { phase: "serving" as const, reviewDigest: preview.reviewDigest, publicKeyPem: preview.publicKeyPem,
    keyId: preview.keyId, expires, url: `http://127.0.0.1:${address.port}${path}`, close };
}
