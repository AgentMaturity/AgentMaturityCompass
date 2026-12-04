import { checkRemoteSpendPolicy, remoteSpendPolicy, remoteSpendPreview, remoteSpendRequest, verifyRemoteSpendReceipt } from "./remoteCaseSpend.js";
import {
  remoteCaseWasReserved,
  reserveRemoteCase,
} from "./remoteCaseAdmission.js";
import { z } from "zod";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import {
  ensureContainedDir,
  readContainedOrNull,
  writeContained,
} from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { readDatasetRevision } from "./datasetRevisions.js";
import { verifyPublishedTraceExample } from "../casebooks/traceCaseReview.js";
const field = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
  .refine((s) => !["constructor", "prototype", "__proto__"].includes(s));
const profile = z.strictObject({
  schema: z.literal("amc.remote-case-endpoint/v1"),
  project: z.string().min(1).max(160),
  agent: z.string().min(1).max(160),
  endpoint: z.string().url().max(2048),
  inputField: field,
  outputField: field,
  runIdField: field,
  timeoutMs: z.number().int().min(50).max(60000),
  requestBudget: z.number().int().min(1).max(4096).default(1),
  credentialEnv: z
    .string()
    .regex(/^AMC_REMOTE_RUN_[A-Z0-9_]+$/)
    .optional(),
  dataUseBasis: z.string().min(1).max(256),
  spend: remoteSpendPolicy.optional(),
});
const hex = z.string().regex(/^[a-f0-9]{64}$/),
  hash = (v: unknown) => sha256Hex(canonicalize(v));
const root = ".amc/eval/remote-cases";
const file = (type: string, id: string) =>
  root + "/" + type + "/" + hex.parse(id) + ".json";
type Env = TEnvelope<unknown>;
type TEnvelope<T> = { data: T; signature: ArtifactSignature };
function principal(w: string, token: string) {
  const a = localObservabilityPrincipal(w, token);
  if (!a.roles.includes("OWNER") || a.roles.includes("AGENT"))
    throw new Error("A tracked human workspace owner is required.");
  return a.userId;
}
function read(w: string, key: string): unknown {
  const bytes = readContainedOrNull(w, key, 256 * 1024);
  if (!bytes) return null;
  const envelope = parseCanonicalJson(bytes) as Env;
  if (
    !verifyArtifactBytesSignature({
      workspace: w,
      artifactKind: "lifecycle-artifact",
      bytes: Buffer.from(canonicalize(envelope.data)),
      signature: envelope.signature,
    })
  )
    throw new Error("Remote case record signature refused.");
  return envelope.data;
}
async function save(w: string, key: string, data: unknown, check: () => void) {
  const args = {
      workspace: w,
      artifactKind: "lifecycle-artifact" as const,
      bytes: Buffer.from(canonicalize(data)),
    },
    signature = await signArtifactBytesAsync(args);
  if (!verifyArtifactBytesSignature({ ...args, signature }))
    throw new Error("Remote case signature refused.");
  check();
  writeContained(w, key, canonicalize({ data, signature }), 0o600);
}
export async function registerRemoteCaseEndpoint(
  w: string,
  token: string,
  raw: unknown
) {
  const data = profile.parse(raw),
    url = new URL(data.endpoint),
    actor = principal(w, token);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error(
      "Use an exact HTTPS endpoint or loopback HTTP endpoint without URL credentials, query or fragment."
    );
  if (data.outputField === data.runIdField)
    throw new Error("Use distinct output and provider run ID fields.");
  if (data.spend) {
    checkRemoteSpendPolicy(data.spend, data.endpoint, Date.now());
    if (data.inputField === "amcSpend" || [data.outputField, data.runIdField].includes("amcSpendReceipt"))
      throw Error("The endpoint mapping uses a reserved spending field.");
  }
  const revision = hash(data);
  await save(w, file("endpoints", revision), data, () => {
    if (principal(w, token) !== actor) throw new Error("Owner changed.");
    if (data.spend) checkRemoteSpendPolicy(data.spend, data.endpoint, Date.now());
  });
  return {
    revision,
    project: data.project,
    endpoint: url.origin + url.pathname,
  };
}
const intent = z.strictObject({
  profile: hex,
  dataset: z.string().min(1),
  revision: hex,
  exampleId: z.string().min(1),
  runKey: z.string().min(1).max(120),
});
type Intent = z.infer<typeof intent>;
function prepare(w: string, token: string, raw: Intent) {
  const actor = principal(w, token),
    args = intent.parse(raw);
  const route = profile.parse(read(w, file("endpoints", args.profile)));
  if (hash(route) !== args.profile)
    throw new Error("Endpoint revision mismatch.");
  const set = readDatasetRevision(w, args.dataset, args.revision),
    example = set.dataset.cases.find((c) => c.id === args.exampleId);
  if (!example) throw new Error("Selected reviewed example unavailable.");
  verifyPublishedTraceExample(w, token, args.dataset, example);
  const source = z
    .object({
      source: z.object({ projectId: z.string(), agentId: z.string() }),
    })
    .parse(example.evidence).source;
  if (source.projectId !== route.project || source.agentId !== route.agent)
    throw new Error("The source and endpoint grant have different scopes.");
  const summary = {
    schema: "amc.remote-case-run/v1",
    args,
    actor,
    project: route.project,
    agent: route.agent,
    endpoint: route.endpoint,
    inputDigest: sha256Hex(example.prompt),
    exampleDigest: hash(example),
    dataUseBasis: route.dataUseBasis,
    maxRequests: 1,
    profileRequestBudget: route.requestBudget,
    ...(route.spend ? { spend: remoteSpendPreview(route.spend, route.requestBudget) } : {}),
  };
  return { summary, digest: hash(summary), route, example };
}
export function previewRemoteCase(w: string, token: string, args: Intent) {
  const { summary, digest } = prepare(w, token, args);
  return { summary, digest };
}
/** Recover an endpoint-issued opaque run ID without contacting the provider or exposing credentials. */
export function remoteCaseStatus(
  w: string,
  token: string,
  args: Intent,
  showProviderId = false
) {
  const { summary } = prepare(w, token, args);
  const requestId = hash(intent.parse(args));
  if (!remoteCaseWasReserved(w, args.profile, requestId))
    return { state: "not-dispatched", requestId };
  const receipt = read(w, file("attempts", requestId)) as {
    schema?: string;
    requestId?: string;
    state?: string;
    providerRunDigest?: string;
  } | null;
  if (!receipt)
    return {
      state: "unresolved",
      requestId,
      reason: "Protected reservation without a completed local receipt.",
    };
  if (
    receipt.schema !== "amc.remote-case-receipt/v1" ||
    receipt.requestId !== requestId
  )
    throw new Error("Remote attempt identity mismatch.");
  if (!showProviderId || !receipt.providerRunDigest) return receipt;
  const retained = read(w, file("provider-runs", requestId));
  if (!retained) return { ...receipt, providerRunId: null };
  const binding = z
    .strictObject({
      requestId: hex,
      profile: hex,
      providerRunId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
    })
    .parse(retained);
  if (
    binding.requestId !== requestId ||
    binding.profile !== summary.args.profile ||
    sha256Hex(binding.providerRunId) !== receipt.providerRunDigest
  )
    throw new Error("Provider run reference differs from the signed receipt.");
  return { ...receipt, providerRunId: binding.providerRunId };
}
async function responseText(
  response: Response,
  limit: number
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing response.");
  let length = 0;
  const pieces: Uint8Array[] = [];
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error("Response limit.");
      }
      pieces.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(pieces)
  );
}
export async function runRemoteCase(
  w: string,
  token: string,
  args: Intent,
  confirm: string
) {
  const { summary, digest, route, example } = prepare(w, token, args);
  if (confirm !== digest)
    throw new Error("Review the exact request preview before sending.");
  const check = () => {
    if (previewRemoteCase(w, token, args).digest !== digest)
      throw new Error("Remote case authority changed.");
  };
  const requestId = hash(args);
  const recordPath = file("attempts", requestId);
  return withControlFileLockAsync({
    root: ensureContainedDir(w, root + "/locks"),
    name: requestId,
    operation: async () => {
      check();
      const base = {
        schema: "amc.remote-case-receipt/v1",
        requestId,
        digest,
        summary,
      };
      const recorded = () => {
        check();
        const old = read(w, recordPath) as {
          requestId?: string;
          schema?: string;
          state?: string;
        } | null;
        if (!old)
          return {
            ...base,
            state: "unresolved",
            reason:
              "The protected request reservation exists without a local receipt.",
          };
        if (old.requestId !== requestId || old.schema !== base.schema)
          throw new Error("Remote attempt identity mismatch.");
        return old;
      };
      if (remoteCaseWasReserved(w, args.profile, requestId)) return recorded();
      const auth = route.credentialEnv
        ? process.env[route.credentialEnv]
        : undefined;
      if (route.credentialEnv && !auth)
        throw new Error("The configured credential reference is unavailable.");
      const preflight = () => {
        check();
        if (route.spend) checkRemoteSpendPolicy(route.spend, route.endpoint, Date.now());
        checkScopedEgress(w, "provider", route.endpoint, {
          agentId: route.agent,
          dataClasses: null,
          purpose: "reviewed-evaluation",
        });
      };
      preflight();
      if (
        !(await reserveRemoteCase(
          w,
          args.profile,
          requestId,
          summary.spend?.maxReservedRequests ?? route.requestBudget,
          preflight
        ))
      )
        return recorded();
      await save(
        w,
        recordPath,
        { ...base, state: "dispatch-pending", startedAt: Date.now() },
        preflight
      );
      let result;
      try {
        preflight();
        const response = await fetch(route.endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(route.timeoutMs),
          headers: {
            "content-type": "application/json",
            "idempotency-key": requestId,
            ...(auth ? { authorization: "Bearer " + auth } : {}),
          },
          body: JSON.stringify({ [route.inputField]: example.prompt,
            ...(route.spend ? { amcSpend: remoteSpendRequest(route.spend, requestId) } : {}) }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          const refused =
            response.status >= 400 &&
            response.status < 500 &&
            response.status !== 408;
          result = {
            state: refused ? "provider-refused" : "unresolved",
            httpStatus: response.status,
          };
        } else {
          const received: unknown = JSON.parse(
            await responseText(response, 64 * 1024)
          );
          const reply = z.record(z.string(), z.unknown()).parse(received),
            output = reply[route.outputField],
            providerRun = reply[route.runIdField];
          if (
            typeof output !== "string" ||
            typeof providerRun !== "string" ||
            providerRun.length < 1 ||
            providerRun.length > 256
          )
            throw new Error("Invalid endpoint mapping.");
          const spendReceipt = route.spend
            ? verifyRemoteSpendReceipt(route.spend, requestId, providerRun, output, reply.amcSpendReceipt) : undefined;
          if (/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(providerRun)) {
            await save(
              w,
              file("provider-runs", requestId),
              { requestId, profile: args.profile, providerRunId: providerRun },
              check
            );
          }
          result = {
            state: "completed",
            ...(spendReceipt ? { spendReceipt } : {}),
            providerRunDigest: sha256Hex(providerRun),
            outputDigest: sha256Hex(output),
            exactReferenceMatch: output === example.expected,
          };
        }
      } catch {
        result = {
          state: "unresolved",
          reason:
            "Dispatch may have completed; inspect the endpoint using the idempotency key before another run.",
        };
      }
      const receipt = { ...base, ...result, finishedAt: Date.now() };
      await save(w, recordPath, receipt, check);
      return receipt;
    },
  });
}
