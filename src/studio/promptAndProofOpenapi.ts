import { controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import { flag, integer, jsonContent, object, stringList, text } from "./protectedOpenapi.js";

const reportReaders = ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"] as const;
const rows = (items: object) => ({ type: "array", items });
const maybe = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const document = { type: "object" };
const agent = { agentId: text };
const check = { ok: flag, errors: stringList };
const signature = object({ path: text, sigPath: text, signatureExists: flag, valid: flag, reason: maybe(text) });
const saved = { path: text, sigPath: text, auditEventId: text };
const policy = object({ policy: document, signature });
const apply = object({ policy: document }, ["policy"]);
const agentPack = { ...agent, packId: text, sha256: text };
const provider = { ...text, enum: ["openai", "anthropic", "gemini", "xai", "openrouter", "generic"], default: "generic" };
const format = { ...text, enum: ["text", "json"], default: "text" };
const state = object({ enabled: flag, nextRefreshTs: maybe(integer) });
const result = object({ ...check, file: text });
const count = { n: { ...integer, minimum: 1, default: 100 } };
const entries = rows(object({ hash: text, ts: integer, type: text }));
const entryHash = { ...text, pattern: "^[a-f0-9]{64}$" };

const rules: Control[] = [
  { method: "GET", path: "/canon", access: readers, summary: "Read the workspace canon and its signature check", data: object({ canon: document, signature }) },
  { method: "GET", path: "/canon/verify", access: readers, summary: "Verify the canon signature", data: signature },
  { method: "POST", path: "/canon/apply", access: owners, summary: "Apply a workspace canon and record the change",
    body: object({ canon: document }, ["canon"]), data: object(saved) },
  { method: "GET", path: "/cgx/policy", access: readers, summary: "Read context graph policy and signature", data: policy },
  { method: "POST", path: "/cgx/policy/apply", access: owners, summary: "Apply context graph policy", body: apply, data: object(saved) },
  { method: "GET", path: "/cgx/pack/latest", access: readers, summary: "Read the latest context pack for an agent",
    query: agent, data: maybe(object({ v: integer, generatedTs: integer, scope: document, agentIdHash: text })) },
  { method: "GET", path: "/cgx/verify", access: reportReaders, summary: "Verify context graph policy, graphs and packs",
    data: object({ policy: signature, workspaceGraph: document, agentGraphs: rows(document), agentPacks: rows(document) }) }
];

const templates: Control[] = [
  { method: "GET", path: "/prompt/policy", access: reportReaders, summary: "Read prompt policy and signature", data: policy },
  { method: "POST", path: "/prompt/policy/apply", access: owners, summary: "Apply prompt policy and record a reason",
    body: object({ policy: document, reason: text }, ["policy"]), data: object({ ...saved, reason: text }) },
  { method: "GET", path: "/prompt/verify", access: reportReaders, summary: "Verify workspace prompt settings", data: object(check) },
  { method: "GET", path: "/prompt/status", access: reportReaders, summary: "List the latest prompt pack for each agent",
    data: object({ agents: rows(object({ ...agent, hasPack: flag, packSha256: maybe(text), packId: maybe(text), generatedTs: maybe(integer) })) }) },
  { method: "POST", path: "/prompt/pack/build", access: operators, summary: "Build a prompt pack for the selected or default agent",
    body: object(agent), bodyOptional: true, data: object({ ...agent, outFile: text, sha256: text,
      pack: object({ packId: text }), signature: document, lint: document, providerFiles: document,
      persisted: document, lintSaved: object({ path: text, sigPath: text }), auditEventId: text }) },
  { method: "GET", path: "/prompt/pack/show", access: reportReaders, summary: "Render a saved prompt for a provider",
    description: "Provider selects a prompt format. This action does not contact the model.",
    query: { ...agent, provider, format }, data: object({ ...agent, provider, format, value: { anyOf: [text, document] } }),
    responses: { "400": { description: "Choose a supported prompt format provider." } } },
  { method: "GET", path: "/prompt/pack/diff", access: reportReaders, summary: "Compare the latest prompt snapshots", query: agent,
    data: object({ ...agent, basePackId: maybe(text), comparePackId: maybe(text), changed: flag, fields: rows(object({ path: text, before: {}, after: {} })) }) },
  { method: "GET", path: "/prompt/scheduler", access: reportReaders, summary: "Check prompt refresh settings", data: object({ state, signature }) },
  { method: "POST", path: "/prompt/scheduler/run-now", access: operators, summary: "Refresh prompts now for one agent or all agents",
    body: object({ agent: { ...text, default: "all" } }), bodyOptional: true, data: object({ built: rows(object({ ...agentPack, lint: text })) }) },
  ...["enable", "disable"].map((action): Control => ({ method: "POST", path: "/prompt/scheduler/" + action, access: operators,
    summary: action === "enable" ? "Enable prompt refresh" : "Pause prompt refresh", data: object({ state, path: text, sigPath: text }) }))
];

const standards: Control[] = [
  { method: "POST", path: "/standard/generate", access: owners, summary: "Generate the standard schema bundle",
    data: object({ metaPath: text, schemaNames: stringList, transparencyHash: text }) },
  { method: "GET", path: "/standard/verify", access: reportReaders, summary: "Verify the standard bundle and record the result",
    data: object({ ...check, meta: maybe(document), transparencyHash: text }) },
  { method: "GET", path: "/standard/schemas", access: reportReaders, summary: "List standard schemas and verification details",
    data: object({ schemas: rows(object({ name: text, sha256: text })), meta: maybe(document), verify: document }) },
  { method: "GET", path: "/standard/schemas/{name}", access: reportReaders, summary: "Read a standard schema", data: object({ name: text, schema: document }) },
  { method: "POST", path: "/standard/validate", access: operators, summary: "Validate a workspace file against a named schema",
    description: "Choose a workspace file outside .amc and .git.", body: object({ schemaId: text, file: text }, ["schemaId", "file"]),
    data: result, responses: { "400": { description: "Check the file location and schema ID." },
      "422": { description: "The file failed validation.", content: jsonContent(result) } } }
];

const history: Control[] = [
  { method: "GET", path: "/trust/status", access: readers, summary: "Check signer configuration, notary reachability and recent log entries",
    data: object({ signature, trust: object({ ok: flag, mode: text, reasons: stringList, signatureValid: flag, notaryReachable: flag }),
      notaryLogTail: object({ ok: flag, entries: rows(document) }) }) },
  { method: "GET", path: "/transparency/tail", access: readers, summary: "Read recent transparency entries", query: count, data: object({ entries }) },
  { method: "GET", path: "/transparency/raw", access: readers, summary: "Read recent entries with seal and public key material",
    query: count, data: object({ entries, seal: maybe(document), sig: maybe(document), auditorPub: maybe(text) }) },
  { method: "GET", path: "/transparency/verify", access: readers, summary: "Verify the transparency log",
    data: object({ ...check, entryCount: integer, lastHash: text }) },
  { method: "GET", path: "/transparency/merkle/root", access: readers, summary: "Read the current and up to twenty previous Merkle roots",
    data: object({ current: maybe(document), history: rows(document) }) },
  { method: "GET", path: "/transparency/merkle/verify", access: readers, summary: "Check log entries against the Merkle index",
    data: object({ ...check, leafCount: integer, root: maybe(text), lagPending: flag, algorithm: maybe(text) }) },
  { method: "POST", path: "/transparency/merkle/prove", access: readers, summary: "Write a proof of inclusion for a recorded entry",
    body: object({ entryHash }, ["entryHash"]), data: object({ outFile: text, proof: object({ entryHash, leafIndex: integer, merkleRoot: text }) }) },
  { method: "POST", path: "/transparency/merkle/verify-proof", access: readers, summary: "Check a saved inclusion proof with server trust settings",
    description: "Use a file inside .amc/transparency/proofs. Inspect the verification result even when the request succeeds.",
    body: object({ file: text }, ["file"]), data: object({ ok: flag, report: document }) }
];

export function promptAndProofOperations() {
  return { ...controlPaths("Canon and context", rules), ...controlPaths("Prompt packs", templates),
    ...controlPaths("Standard schemas", standards), ...controlPaths("Trust and transparency", history) };
}
