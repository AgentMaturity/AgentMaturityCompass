import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import jcs from "canonicalize";
import { z } from "zod";
import { ed25519Signer, signDsse, verifyDsse } from "../attest/dsse.js";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { conversationMethod, maxConversationTurns } from "../eval/conversationScript.js";
import { method, profileDigest } from "../diagnostic/practice/profile.js";
import { commitment, practiceWindow } from "../diagnostic/practice/receipts.js";
import { practiceMonitor } from "../diagnostic/practice/recorder.js";
import { normalizeAgentId } from "../fleet/paths.js";
import { listAgents, loadAgentConfig, verifyAgentConfigSignature } from "../fleet/registry.js";
import { loadGatewayConfig, resolveGatewayConfigEnv, verifyGatewayConfigSignature } from "../gateway/config.js";
import { practiceRoute } from "../gateway/practiceRoute.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";

export type TargetPurpose = "practice" | "conversation";
export const revokeCommand = (targetId: string) => `amc agent add --revoke-target ${targetId}`;
const conversationProfile = { canRecallMessages: false, revokeCommand: revokeCommand("TARGET_ID"), purpose: "conversation" as const, method: conversationMethod,
  profileDigest: sha256Hex(JSON.stringify([conversationMethod, maxConversationTurns, "same-route", "text-only"])) };
const mediaType = "application/vnd.amc.practice-target.v1+json";
const id = z.string().uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/);
const registration = z.strictObject({
  targetId: id, agentId: z.string().min(1).max(128), model: modelName, review: hash,
  at: z.number().int().safe().nonnegative(), monitor: hash, phase: z.enum(["approved", "revoked"]), purpose: z.literal("conversation").optional()
});
type Registration = z.infer<typeof registration>;
const session = (targetId: string, phase: Registration["phase"]) => `external-target-v1-${phase}-${targetId}`;

function snapshot(workspace: string, agentId: string) {
  const agent = verifyAgentConfigSignature(workspace, agentId);
  const gateway = verifyGatewayConfigSignature(workspace);
  if (!agent.valid || !gateway.valid) throw new Error("Sign the agent and gateway configurations before using practice.");
  return commitment([sha256Hex(readFileSync(agent.configPath)), sha256Hex(readFileSync(gateway.configPath))]);
}

/** The caller can only select an existing signed route. Never take an endpoint or credential from a request. */
export function reviewTarget(workspace: string, trust: TrustContext, agentId: string, model: string, purpose: TargetPurpose = "practice") {
  if (agentId.length > 128 || normalizeAgentId(agentId) !== agentId || !modelName.safeParse(model).success)
    throw new Error("Use a registered agent ID and the model's exact name.");
  if (process.env.AMC_AGENT_BASE_URL?.trim()) throw new Error("Remove the direct agent override before using the gateway.");
  const monitor = practiceMonitor(workspace, trust);
  const config = snapshot(workspace, agentId);
  const agent = loadAgentConfig(workspace, agentId);
  const gateway = resolveGatewayConfigEnv(loadGatewayConfig(workspace));
  if (config !== snapshot(workspace, agentId)) throw new Error("Configuration changed during review.");
  const { routePrefix, upstreamId, openaiCompatible } = agent.provider;
  const routes = gateway.routes.filter(item => item.prefix === routePrefix);
  const route = routes[0], upstream = gateway.upstreams[upstreamId];
  if (agent.id !== agentId || !openaiCompatible || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(routePrefix) ||
      !upstream || !route || routes.length !== 1 || !route.stripPrefix || !route.openaiCompatible ||
      (route.agentId ?? "default") !== agentId || route.upstream !== upstreamId ||
      gateway.listen.host !== "127.0.0.1" || !gateway.listen.port || gateway.streamPassthrough ||
      upstream.auth.type === "query_env")
    throw new Error("Choose a signed local gateway with a buffered OpenAI-compatible route for this agent.");
  const url = new URL(upstream.baseUrl);
  const local = url.hostname === "127.0.0.1" && upstream.allowLocalhost === true;
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password ||
      url.search || url.hash || new URL(agent.provider.baseUrl).href !== url.href)
    throw new Error("The agent and gateway must agree on one HTTPS or approved loopback destination without credentials.");
  const target = { agentId, model, upstreamId, providerId: upstream.providerId ?? upstreamId,
    destination: upstream.baseUrl, endpoint: `http://127.0.0.1:${gateway.listen.port}${routePrefix}/v1/chat/completions`,
    routeDigest: practiceRoute(gateway, route), monitor, config,
    ...(purpose === "conversation" ? conversationProfile : { method, profileDigest }) };
  return { ...target, digest: commitment(target) };
}
export type TargetReview = ReturnType<typeof reviewTarget>;

function write(workspace: string, input: Registration) {
  const item = registration.parse(input);
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  if (signer.keyid !== sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"))) throw new Error("Recorder key changed.");
  const payload = jcs(signDsse(mediaType, Buffer.from(jcs(item)!), signer))!;
  const sessionId = session(item.targetId, item.phase);
  const ledger = openLedger(workspace);
  try {
    const conversation = item.purpose === "conversation";
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: conversation ? "amc-conversation-target" : "amc-practice-target",
      binarySha256: conversation ? conversationProfile.profileDigest : profileDigest });
    let eventId: string;
    try {
      eventId = ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload, payloadExt: "json",
        inline: true, ts: item.at, meta: { auditType: "EXTERNAL_TARGET_V1", phase: item.phase } });
    } finally { ledger.sealSession(sessionId); }
    if (item.phase === "approved") ledger.db.prepare(
      "INSERT INTO external_targets (target_id,agent_id,kind,endpoint_ref,producer_key_id,created_ts,registration_event_id) VALUES (?,?,'gateway',?,?,?,?)"
    ).run(item.targetId, item.agentId, item.review, signer.keyid, item.at, eventId);
  } finally { ledger.close(); }
}

export function registerTarget(workspace: string, trust: TrustContext, agentId: string, model: string, digest: string,
  purpose: TargetPurpose = "practice") {
  const review = reviewTarget(workspace, trust, agentId, model, purpose);
  if (digest !== review.digest) throw new Error("Review the current model and gateway before approving.");
  const at = Date.now(), targetId = randomUUID();
  write(workspace, { targetId, agentId, model, review: digest, monitor: review.monitor, at, phase: "approved",
    ...(purpose === "conversation" ? { purpose } : {}) });
  return { targetId, agentId, model, expiresAt: at + practiceWindow,
    ...(purpose === "conversation" ? { canRecallMessages: false, revokeCommand: revokeCommand(targetId) } : {}) };
}

function approval(ledger: Ledger, targetId: string, monitor: string, requireIndex: boolean) {
  id.parse(targetId);
  if (ledger.db.prepare("SELECT 1 FROM sessions WHERE session_id=?").get(session(targetId, "revoked")))
    throw new Error("This practice target was revoked.");
  const rows = ledger.db.prepare(
    "SELECT e.* FROM evidence_events e JOIN sessions s USING(session_id) WHERE e.session_id=? AND s.session_seal_sig IS NOT NULL"
  ).all(session(targetId, "approved")) as EvidenceEvent[];
  const event = rows[0];
  if (rows.length !== 1 || !event || event.event_type !== "audit") throw new Error("No signed practice target was found.");
  const payload = readEventPayload(ledger.workspace, event);
  if (payload.status !== "ok" || payload.bytes.length > 8192 || sha256Hex(payload.bytes) !== event.payload_sha256)
    throw new Error("Practice approval could not be read.");
  const key = getSigningPublicKeyPem(ledger.workspace, "artifact-seal");
  const fingerprint = sha256Hex(key);
  const proof = verifyDsse(JSON.parse(payload.bytes.toString("utf8")), mediaType, new Map([[fingerprint, key]]));
  if (!proof.ok) throw new Error("Practice approval did not verify. Review the current key.");
  const item = registration.parse(JSON.parse(proof.payload.toString("utf8")));
  if (!proof.payload.equals(Buffer.from(jcs(item)!)) || item.at !== event.ts || item.at > Date.now() ||
      item.phase !== "approved" || item.targetId !== targetId || item.monitor !== monitor)
    throw new Error("The signed target does not match.");
  if (requireIndex && !ledger.db.prepare(
    "SELECT 1 FROM external_targets WHERE target_id=? AND agent_id=? AND kind='gateway' AND endpoint_ref=? AND producer_key_id=? AND created_ts=? AND registration_event_id=?"
  ).get(targetId, item.agentId, item.review, fingerprint, item.at, event.id)) throw new Error("The target index does not match its signed registration.");
  return item;
}

function readTarget(workspace: string, trust: TrustContext, targetId: string, requireIndex: boolean) {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const version = () => ledger.db.pragma("data_version", { simple: true });
    const before = version();
    const item = approval(ledger, targetId, practiceMonitor(workspace, trust), requireIndex);
    if (version() !== before) throw new Error("The ledger changed. Review the target again.");
    return item;
  } finally { ledger.close(); }
}

export function approvedTarget(workspace: string, trust: TrustContext, targetId: string, purpose: TargetPurpose = "practice") {
  const item = readTarget(workspace, trust, targetId, true);
  if (Date.now() >= item.at + practiceWindow) throw new Error("This approval expired. Review the current target.");
  if ((item.purpose ?? "practice") !== purpose)
    throw new Error(`That connection is not approved for ${purpose}. Review a separate --${purpose}-target.`);
  const review = reviewTarget(workspace, trust, item.agentId, item.model, purpose);
  if (review.digest !== item.review) throw new Error("The target changed. Review it again before running.");
  return review;
}

export function revokeTarget(workspace: string, trust: TrustContext, targetId: string) {
  const item = readTarget(workspace, trust, targetId, false);
  write(workspace, { ...item, phase: "revoked", at: Date.now() });
  return { targetId, revoked: true };
}

/** Show signed approvals even when a changed configuration makes them ineligible to run.
 * No destination is displayed for an existing approval until a fresh review matches it. */
export function targetChoices(workspace: string, trust: TrustContext) {
  const monitor = practiceMonitor(workspace, trust);
  const agents = new Set(listAgents(workspace).filter(item => item.configSigned).map(item => item.id));
  if (verifyAgentConfigSignature(workspace, "default").valid) agents.add("default");
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const prefix = session("", "approved");
    const rows = ledger.db.prepare(
      "SELECT session_id FROM sessions WHERE session_id GLOB ? AND started_ts>=? AND binary_path!='amc-conversation-target' AND NOT EXISTS " +
      "(SELECT 1 FROM sessions r WHERE r.session_id=? || substr(sessions.session_id,?)) ORDER BY started_ts DESC LIMIT 51"
    ).all(prefix + "*", Date.now() - practiceWindow, session("", "revoked"), prefix.length + 1) as { session_id: string }[];
    let unavailable = 0;
    const targets = rows.slice(0, 50).flatMap(row => {
      try {
        const item = approval(ledger, row.session_id.slice(prefix.length), monitor, false);
        if (item.purpose === "conversation") return [];
        return [{ targetId: item.targetId, agentId: item.agentId, model: item.model, expiresAt: item.at + practiceWindow }];
      } catch {
        // Do not let an old key or an unreadable approval hide other signed connections.
        unavailable++;
        return [];
      }
    });
    return { agents: [...agents], targets, unavailable, more: rows.length > 50 };
  } finally { ledger.close(); }
}
