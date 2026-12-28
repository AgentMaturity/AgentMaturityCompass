/**
 * The agent's A4 context plugin file (P1-61 writes it at Adapt Build; P2-37 loads it into Studio native tasks): the
 * attributed literal `{ schema, name, order 160, source a4:<projectId>@r<n>, sha256, text }` at
 * `<agent>/a4/context-plugin.json`, signed beside it as an `a4-context-plugin` artifact. One definition for the writer
 * (src/a4/adaptContextPlugin.ts) and the loader (src/studio/nativeTaskContext.ts).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { getAgentPaths } from "../fleet/paths.js";
import { openLedger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { readAndVerifyArtifactFileSignature } from "../lifecycle/artifactSignature.js";
import { sha256Hex } from "../utils/hash.js";

export const AGENT_CONTEXT_PLUGIN_SCHEMA = "amc.a4-context-plugin/v1";
export const AGENT_CONTEXT_PLUGIN_ORDER = 160;
export const AGENT_CONTEXT_PLUGIN_ARTIFACT = "a4-context-plugin";
const MAX_PLUGIN_BYTES = 1 << 20;
/** What a chat hands to its program as instructions (environment size): the prompt pack and this text together. With more it hands over neither. */
export const AGENT_INSTRUCTIONS_MAX_BYTES = 64 * 1024;
/** In an instruction `{{name}}` stands for a value of AMC's, and an unknown one stops the chat. A form letter in the words of a person must not. */
export const withoutPlaceholders = (text: string): string => text.replace(/\{(?=\{)/g, "{ ");

export const agentContextPluginFileSchema = z.strictObject({
  schema: z.literal(AGENT_CONTEXT_PLUGIN_SCHEMA), name: z.string().min(1), order: z.literal(AGENT_CONTEXT_PLUGIN_ORDER),
  source: z.string().regex(/^a4:[A-Za-z0-9_-]+@r\d+$/), sha256: z.string().regex(/^[0-9a-f]{64}$/), text: z.string().min(1)
});
export type AgentContextPluginFile = z.infer<typeof agentContextPluginFileSchema>;

export const agentContextPluginPath = (workspace: string, agentId: string): string => join(getAgentPaths(workspace, agentId).rootDir, "a4", "context-plugin.json");

export type SignedAgentContextPlugin =
  | { readonly status: "absent" }
  | { readonly status: "unverified"; readonly reason: string; /** Nothing is left to look at, so the plan writes it anew. */ readonly gone?: true }
  | { readonly status: "verified"; readonly plugin: AgentContextPluginFile; readonly fileSha256: string };

/**
 * Whether a plan of this agent recorded the file: one of its revisions holds the checksum. A retired plan counts no more. The rows are read
 * without a check of their signatures: one that somebody added only makes AMC stricter, and one that is missing breaks the plan's own chain.
 */
function plannedFile(workspace: string, agentId: string): boolean {
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return false;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return hasTable(ledger.db, "a4_revisions") && ledger.db.prepare(`SELECT 1 FROM a4_projects p JOIN a4_revisions r ON r.project_id = p.project_id
      WHERE p.agent_id = ? AND p.stage <> 'retired' AND json_extract(r.resource_digests_json, '$.context.contextPluginSha256') IS NOT NULL LIMIT 1`).get(agentId) !== undefined;
  } finally { ledger.close(); }
}

/**
 * The plugin from one read of its bytes, accepted only when its artifact signature verifies under this workspace's keys,
 * the body parses and its text hashes to its sha256. A file without a signature, or with a bad one, is `unverified`, and
 * so is one that is gone although its signature or the plan of the agent still names it. `absent`: there never was one.
 */
export function readSignedAgentContextPlugin(workspace: string, agentId: string): SignedAgentContextPlugin {
  const checked = readAndVerifyArtifactFileSignature({ workspace, path: agentContextPluginPath(workspace, agentId),
    artifactKind: AGENT_CONTEXT_PLUGIN_ARTIFACT, requireDomainSeparated: true, maxArtifactBytes: MAX_PLUGIN_BYTES });
  if (checked.reason === "artifact missing") return checked.signatureExists || plannedFile(workspace, agentId) ? { status: "unverified", reason: "the file is gone", gone: true } : { status: "absent" };
  if (!checked.valid || checked.artifactBytes === null) return { status: "unverified", reason: checked.reason ?? "signature invalid" };
  let plugin: AgentContextPluginFile;
  try {
    plugin = agentContextPluginFileSchema.parse(JSON.parse(checked.artifactBytes.toString("utf8")));
  } catch {
    return { status: "unverified", reason: "not an A4 context plugin" };
  }
  if (sha256Hex(plugin.text) !== plugin.sha256) return { status: "unverified", reason: "text does not match its sha256" };
  return { status: "verified", plugin, fileSha256: sha256Hex(checked.artifactBytes) };
}
