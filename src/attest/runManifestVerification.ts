import { z } from "zod";
import jcs from "canonicalize";
import { sha256Hex } from "../utils/hash.js";
import { verifyDsse } from "./dsse.js";

/** This verifier never loads a workspace, calls a provider or accepts a trust decision from the file. */
export const MANIFEST_PAYLOAD = "application/vnd.amc.run-manifest.v1+json";
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+:/-]{0,199}$/);
const route = z.strictObject({ providerId: label, model: label });
const namedHash = z.strictObject({ name: label, sha256: hash });
const missing = z.strictObject({ unreadable: label });
const policyDigest = z.union([hash, missing, z.null()]);
const trigger = z.strictObject({
  kind: z.enum(["studio", "human", "service", "user"]), provider: label, subjectSha256: hash
});
const identity = z.strictObject({
  agentId: label, delegateSha256: hash.nullable(), trigger: trigger.nullable(),
  credential: z.enum(["studio-session", "lease-v1", "lease-v2", "not-recorded"]),
  delegationChainDigest: hash.nullable()
});
const harness = z.strictObject({
  digest: hash, workspaceDigest: hash, model: route, fallbackRoutes: z.array(route),
  promptCompositionSha256: hash, providerSettingsSha256: hash, runSettingsSha256: hash,
  tools: z.array(namedHash).nullable(), offeredToolsSha256: hash.nullable(),
  mcpServers: z.union([missing, z.array(z.strictObject({ id: label, scope: label, sha256: hash, pinState: label.nullable() }))]),
  policy: z.strictObject({ actions: policyDigest, approvals: policyDigest, budgets: policyDigest,
    tools: z.union([missing, z.strictObject({ sha256: hash.nullable(), signed: z.boolean() })]),
    compiled: policyDigest, floor: policyDigest, execution: hash.nullable() })
});
const request = route.extend({
  harnessDigest: hash, requestSha256: hash, systemPromptSha256: hash, toolSchemaSha256: hash.nullable(),
  reasoningEffort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max", "other"]).nullable(),
  settingsSha256: hash, maxTokens: z.number().int().nonnegative().nullable()
});
export const runManifestSchema = z.strictObject({
  schema: z.literal("amc.run-manifest/v1"),
  sessionSha256: hash, monitorFingerprint: hash, sealEventHash: hash,
  sessionRoot: hash, startedAt: z.number().int(), endedAt: z.number().int(), eventCount: z.number().int().positive(),
  identity, harnesses: z.array(harness).min(1), requests: z.array(request).min(1),
  trial: z.strictObject({ reviewDigest: hash, headDigest: hash, answersDigest: hash, packDigest: hash.nullable(),
    connection: z.enum(["sample", "key", "configured", "local", "chatgpt"]) }).nullable(),
  replies: z.array(hash)
}).refine(run => run.requests.every(row => run.harnesses.some(h => h.digest === row.harnessDigest)),
  "The request has no matching harness.");
export type RunManifest = z.infer<typeof runManifestSchema>;
const fileSchema = z.strictObject({
  kind: z.literal("amc.signed-run/v1"), publicKeyPem: z.string().min(1).max(2048),
  envelope: z.strictObject({ payloadType: z.literal(MANIFEST_PAYLOAD), payload: z.string().max(4_000_000),
    signatures: z.array(z.strictObject({ keyid: hash, sig: z.string().max(256) })).length(1) })
});

export function runCheckCode(keyFingerprint: string, payload: string): string {
  return `AMC1-${hash.parse(keyFingerprint)}-${sha256Hex(payload)}`;
}

export function verifyRunCode(input: unknown, code: string) {
  const file = fileSchema.parse(input);
  const key = /^AMC1-([0-9a-f]{64})-[0-9a-f]{64}$/.exec(code)?.[1];
  if (!key || runCheckCode(key, file.envelope.payload) !== code) throw new Error("The file does not match this run code.");
  return { run: verifyRunManifest(file, key), key, publicKeyPem: file.publicKeyPem };
}

export function verifyRunManifest(input: unknown, expectedKeyFingerprint: string): RunManifest {
  const file = fileSchema.parse(input);
  const key = hash.parse(expectedKeyFingerprint);
  if (key !== sha256Hex(file.publicKeyPem)) throw new Error("This file uses a different signing key.");
  const result = verifyDsse(file.envelope, MANIFEST_PAYLOAD, new Map([[key, file.publicKeyPem]]));
  if (!result.ok) throw new Error("The run signature did not verify.");
  const run = runManifestSchema.parse(JSON.parse(result.payload.toString("utf8")));
  if (!result.payload.equals(Buffer.from(jcs(run)!))) throw new Error("The signed content is not canonical.");
  return run;
}
