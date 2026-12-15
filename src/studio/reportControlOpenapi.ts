import { controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import { flag, integer, jsonContent, object, text } from "./protectedOpenapi.js";

const reportReaders = ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"] as const;
const document = { type: "object" };
const rows = (items: object) => ({ type: "array", items });
const maybe = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const choice = (...values: string[]) => ({ ...text, enum: values });
const id = { ...text, pattern: "\\S" };
const digest = { ...text, minLength: 64, maxLength: 64 };
const paths = { path: text, sigPath: text };
const signature = object({ ...paths, valid: flag, reason: maybe(text), signatureExists: flag });
const policy = object({ policy: document, signature });
const apply = object({ policy: document }, ["policy"]);
const approval = { requestId: text, approvalRequestId: text, intentId: text };
const artifact = { outFile: text, sha256: digest };
const namedScope = { scopeType: choice("WORKSPACE", "NODE", "AGENT"), scopeId: text };
const cert = object({ ...artifact, cert: document, transparencyHash: text, latestPath: text, timestampedPath: text, attestation: document });
const invalid = { "400": { description: "Check the requested inputs." } };
const scheduler: Control[] = ["enable", "disable"].map(action => ({
  method: "POST", path: "/assurance/scheduler/" + action, access: operators,
  summary: action === "enable" ? "Start scheduled assurance runs" : "Stop scheduled assurance runs",
  data: object({ ...paths, state: document })
}));

const assurance: Control[] = [
  { method: "GET", path: "/assurance/policy", access: readers, summary: "Read the assurance policy and check its signature", data: policy },
  { method: "POST", path: "/assurance/policy/apply", access: owners, summary: "Sign and apply assurance policy",
    body: apply, data: object(paths), responses: invalid },
  { method: "GET", path: "/assurance/runs/{runId}", access: readers, summary: "Inspect an assurance run, findings and trace references",
    data: object({ run: document, report: document, findings: document, traceRefs: document }),
    responses: { "404": { description: "No run with this ID." } } },
  { method: "POST", path: "/assurance/cert/issue", access: operators, summary: "Issue an assurance certificate for a run",
    body: object({ runId: id, outFile: text }, ["runId"]), data: cert, responses: invalid },
  { method: "GET", path: "/assurance/cert/latest", access: readers, summary: "Read the latest certificate and any waiver",
    data: object({ latest: maybe(document), waiver: maybe(document) }) },
  { method: "POST", path: "/assurance/waiver/request", access: owners, summary: "Request a time-limited assurance waiver",
    description: "The request goes to the approval inbox. AMC limits the duration to 1 through 72 hours.",
    body: object({ reason: id, hours: { ...integer, minimum: 1, maximum: 72, default: 24 } }, ["reason"]),
    data: object({ ...approval, hours: integer }), responses: invalid },
  { method: "GET", path: "/assurance/waiver/status", access: readers, summary: "Check active, pending and past waivers",
    data: object({ active: maybe(document), latest: maybe(document), waivers: rows(document), pending: rows(document),
      activated: rows(document), deferredTimestampCollisions: rows(text) }) },
  { method: "POST", path: "/assurance/waiver/revoke", access: owners, summary: "Revoke an assurance waiver",
    bodyOptional: true, body: object({ waiverId: id }), data: object({ revoked: flag, waiverId: text, reason: text }) },
  { method: "GET", path: "/assurance/scheduler/status", access: readers, summary: "Read the assurance schedule and its signature",
    data: object({ state: document, signature }) },
  { method: "POST", path: "/assurance/scheduler/run-now", access: operators, summary: "Run scheduled assurance checks now",
    data: object({ run: document, cert: maybe(cert), scheduler: document, certificateFailure: maybe(document) }) },
  ...scheduler
];

const trustLabel = choice("LOW", "MEDIUM", "HIGH");
const scope = { scope: choice("workspace", "node", "agent"), id: text };
const bench = { benchId: text, version: text };
const registry = object({ id, type: choice("file", "http"), base: id, pinnedRegistryFingerprint: digest,
  allowSignerFingerprints: rows(digest), allowTrustLabels: rows(trustLabel), requireBenchProofs: flag, autoUpdate: flag },
["id", "type", "base", "pinnedRegistryFingerprint"]);
const registries = object({ benchRegistries: object({ version: integer, registries: rows(registry) }, ["registries"]) }, ["benchRegistries"]);
const labels = object({ industry: choice("software", "fintech", "health", "manufacturing", "other"),
  agentType: choice("code-agent", "support-agent", "ops-agent", "research-agent", "sales-agent", "other"),
  deployment: choice("single", "host", "k8s", "compose") });
const file = { file: text, sha256: digest, generatedTs: integer, scopeType: namedScope.scopeType };

const benchmarks: Control[] = [
  { method: "GET", path: "/bench/policy", access: readers, summary: "Read the benchmark policy and signature", data: policy },
  { method: "POST", path: "/bench/policy/apply", access: owners, summary: "Apply the benchmark policy",
    body: apply, data: object(paths), responses: invalid },
  { method: "POST", path: "/bench/create", access: operators, summary: "Build a benchmark file for a scope and time window",
    bodyOptional: true, body: object({ ...scope, outFile: text, windowDays: integer, named: flag, labels }),
    data: object({ ...artifact, bench: document, signature: document, piiScan: document, buildMeta: document }) },
  { method: "GET", path: "/bench/exports", access: readers, summary: "List exported benchmark files",
    data: object({ exports: rows(object({ ...file, benchId: text, trustLabel })) }) },
  { method: "GET", path: "/bench/imports", access: readers, summary: "List imported benchmark files and their issuers",
    data: object({ imports: rows(object({ ...bench, importedTs: integer, registryId: text, registryFingerprint: digest,
      signerFingerprint: digest, trustLabel, scopeType: namedScope.scopeType, sha256: digest, sourceUrl: text })) }) },
  { method: "GET", path: "/bench/registries", access: readers, summary: "Read configured registries and their signature",
    data: object({ registries, signature }) },
  { method: "POST", path: "/bench/registry/add", access: owners, summary: "Register a pinned source or replace the registry list",
    body: { oneOf: [registry, object({ replaceAll: { const: true }, config: registries }, ["replaceAll", "config"])] },
    data: object(paths), responses: invalid },
  { method: "GET", path: "/bench/registry/browse", access: readers, summary: "Find benchmarks in a configured registry",
    query: { registryId: id, query: text }, requiredQuery: ["registryId"], responses: invalid,
    data: object({ registryId: text, registryFingerprint: digest, benches: rows(document) }) },
  { method: "POST", path: "/bench/import", access: operators, summary: "Import a benchmark from a configured registry",
    body: object({ registryId: id, benchRef: id }, ["registryId", "benchRef"]),
    data: object({ ...bench, filePath: text, registryFingerprint: digest }), responses: invalid },
  { method: "POST", path: "/bench/compare", access: operators, summary: "Compare a scope against imports or one registry",
    bodyOptional: true, body: object({ ...scope, against: { ...text, pattern: "^(imported|registry:.+)$" } }),
    data: object({ comparison: document, ...paths, transparencyHash: text }) },
  { method: "GET", path: "/bench/comparison/latest", access: readers, summary: "Read the latest saved comparison",
    data: object({ latest: maybe(document), path: text, exists: flag }) },
  { method: "POST", path: "/bench/publish", access: owners, summary: "Request or execute benchmark publication",
    description: "Request publication with explicit owner consent. To publish after review, send execute and the approval ID.",
    body: { oneOf: [object({ execute: { const: false }, file: id, registryDir: id, registryKeyPath: id,
      agentId: id, explicitOwnerAck: { const: true } }, ["file", "registryDir", "registryKeyPath", "explicitOwnerAck"]),
    object({ execute: { const: true }, approvalRequestId: id }, ["execute", "approvalRequestId"])] },
    data: { oneOf: [object({ ...approval, ...bench }, ["approvalRequestId"]),
      object({ ...bench, targetPath: text, indexPath: text, sigPath: text, transparencyHash: text }, ["targetPath"])] }, responses: invalid },
  { method: "POST", path: "/benchmarks/ingest", access: ["OPERATOR", "OWNER", "AUDITOR"],
    summary: "Read trusted benchmarks from a file or directory", body: object({ path: id }, ["path"]),
    data: object({ imported: rows(document) }), responses: invalid },
  { method: "GET", path: "/benchmarks/list", access: readers, summary: "List imported benchmark results",
    data: object({ benchmarks: rows(document) }) },
  { method: "GET", path: "/benchmarks/stats", access: readers, summary: "Group imported results and read chart points",
    query: { groupBy: choice("archetype", "riskTier", "trustLabel") },
    data: object({ count: integer, groups: rows(document), scatter: rows(document) }) }
];

const saved = object({ ...artifact, passport: document, signature: document, piiScan: document, cachePath: text,
  cacheSigPath: text, transparencyCreatedHash: text, transparencyExportedHash: text });
const verified = object({ ok: flag, passport: maybe(document), harness: document, errors: rows(document), fileSha256: digest });
const issue = { ...namedScope, outFile: text };
const passports: Control[] = [
  { method: "GET", path: "/passport/policy", access: reportReaders, summary: "Read passport policy and signature", data: policy },
  { method: "POST", path: "/passport/policy/apply", access: owners, summary: "Apply passport policy",
    body: apply, data: object({ ...paths, transparencyHash: text }), responses: invalid },
  { method: "POST", path: "/passport/create", access: operators, summary: "Create a signed passport",
    bodyOptional: true, body: object(issue), data: saved },
  { method: "GET", path: "/passport/cache/latest", access: reportReaders, summary: "Read a saved passport and its signature",
    query: { scope: namedScope.scopeType, id: text }, data: object({ scope: object(namedScope), passport: maybe(document), signature }) },
  { method: "POST", path: "/passport/export", access: owners, summary: "Save a passport or request external sharing",
    description: "For external sharing, send externalShare true. After approval, send the approval ID alone.",
    bodyOptional: true, body: object({ ...issue, externalShare: flag, approvalRequestId: id }), data: saved,
    responses: { "202": { description: "Sharing awaits approval.", content: jsonContent(object(approval)) } } },
  { method: "POST", path: "/passport/verify", access: operators, summary: "Check a passport file against trusted keys",
    body: object({ file: id }, ["file"]), data: verified,
    responses: { ...invalid, "422": { description: "The passport failed verification.", content: jsonContent(verified) } } },
  { method: "GET", path: "/passport/exports", access: reportReaders, summary: "List exported passport files",
    data: object({ exports: rows(object({ ...file, passportId: text, status: choice("VERIFIED", "INFORMATIONAL", "UNTRUSTED") })) }) },
  { method: "GET", path: "/passport/badge", access: "anyPrincipal", summary: "Read an agent's passport badge",
    description: "An agent sees its own badge. A viewer, operator, auditor or owner can select an agent. The badge can create a missing passport.",
    query: { agentId: text }, data: object({ badge: text }) }
];

export function reportControlOperations() {
  return { ...controlPaths("Studio assurance", assurance), ...controlPaths("Benchmarks", benchmarks),
    ...controlPaths("Agent passports", passports) };
}
