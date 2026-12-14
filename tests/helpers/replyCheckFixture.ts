import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import jcs from "canonicalize";
import { ed25519Signer, signDsse } from "../../src/attest/dsse.js";
import { MANIFEST_PAYLOAD, type RunManifest } from "../../src/attest/runManifestVerification.js";
import { type ReplyRules, type ReplySetup } from "../../src/attest/replyCheckSchema.js";
import { sha256Hex } from "../../src/utils/hash.js";

export const checker = await import(pathToFileURL(resolve("dist/attest/replyChecker.js")).href) as typeof import("../../src/attest/replyChecker.js");
export const seed = "amc-reply-completion/2026-12-14/v1";
export const hash = sha256Hex(seed);
function key() {
  return ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString());
}
export const roles = { auditor: key(), monitor: key(), session: key(), lease: key() };
export const artifact = roles.auditor;
export const excluded = { monitor: roles.monitor.keyid, session: roles.session.keyid, lease: roles.lease.keyid, auditor: roles.auditor.keyid };
export function reserve(checks: ReplyRules) {
  return checker.openReplyChecker({ checksDigest: sha256Hex(jcs(checks)!), artifactFingerprint: artifact.keyid,
    monitorFingerprint: excluded.monitor, reviewDigest: hash, excluded }, checks);
}

export function manifest(run: RunManifest) {
  return { kind: "amc.signed-run/v2", publicKeyPem: artifact.publicKeyPem,
    envelope: signDsse(MANIFEST_PAYLOAD, Buffer.from(jcs(run)!), artifact) };
}

/** Synthetic inputs use the production run schema, signature and real checker process. */
export function sample(setup: ReplySetup, blocks: string[]): RunManifest {
  const model = { providerId: "stub", model: "test" };
  return {
    schema: "amc.run-manifest/v2", sessionSha256: hash, monitorFingerprint: excluded.monitor, sealEventHash: hash,
    sessionRoot: hash, startedAt: setup.issuedAt, endedAt: Date.now(), eventCount: 8,
    identity: { agentId: "agent", delegateSha256: null, credential: "studio-session", delegationChainDigest: null,
      trigger: { kind: "studio", provider: "LOCAL_USER", subjectSha256: hash } },
    harnesses: [{ digest: hash, workspaceDigest: hash, model, fallbackRoutes: [], promptCompositionSha256: hash,
      providerSettingsSha256: hash, runSettingsSha256: hash, tools: [], offeredToolsSha256: null, mcpServers: [],
      policy: { actions: hash, approvals: hash, budgets: hash, tools: { sha256: hash, signed: true }, compiled: null, floor: hash, execution: hash } }],
    requests: [{ ...model, harnessDigest: hash, offeredTools: [], requestSha256: hash, systemPromptSha256: hash,
      toolSchemaSha256: null, reasoningEffort: null, settingsSha256: hash, maxTokens: 1024 }],
    trial: { reviewDigest: hash, headDigest: hash, answersDigest: hash, packDigest: null, connection: "sample", check: { setup } },
    replies: blocks.map(text => sha256Hex(text)), endings: ["complete"]
  };
}
