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
  | { readonly status: "unverified"; readonly reason: string; /** The part Job may write the file anew: nothing that the part Rules wrote is lost with it. */ readonly anew?: true }
  | { readonly status: "verified"; readonly plugin: AgentContextPluginFile; readonly fileSha256: string };

/**
 * The file that the plan of this agent wrote last, by its checksum, and whether the part Rules ever wrote one. null: no plan wrote it, or the
 * plan is retired. A part that is opened again copies its old Build along, so the first mention of a checksum counts, never the last one.
 * The rows are read without a check of their signatures: one that somebody added only makes AMC stricter, and one that is missing breaks the
 * plan's own chain.
 */
function lastWritten(workspace: string, agentId: string): { readonly fileSha256: string; readonly rules: boolean } | null {
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return null;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    if (!hasTable(ledger.db, "a4_revisions")) return null;
    const rows = ledger.db.prepare(`SELECT json_extract(r.spec_json, '$.build.context.fileSha256') AS rules, (SELECT json_extract(f.value, '$.sha256')
        FROM json_each(r.spec_json, '$.build.files') f WHERE json_extract(f.value, '$.writer') = 'context-plugin') AS job
      FROM a4_projects p JOIN a4_revisions r ON r.project_id = p.project_id
      WHERE p.agent_id = ? AND p.stage <> 'retired' ORDER BY r.ts, r.revision_no`).all(agentId) as Array<{ rules: string | null; job: string | null }>;
    const fileSha256 = [...new Set(rows.flatMap((row) => row.rules ?? row.job ?? []))].at(-1);
    return fileSha256 === undefined ? null : { fileSha256, rules: rows.some((row) => row.rules !== null) };
  } finally { ledger.close(); }
}

/**
 * The plugin from one read of its bytes, accepted only when its artifact signature verifies under this workspace's keys,
 * the body parses, its text hashes to its sha256 and it is the one that the plan of the agent wrote last. Every other file is
 * `unverified`, and so is one that is gone although its signature or the plan still names it. `absent`: there never was one.
 */
export function readSignedAgentContextPlugin(workspace: string, agentId: string): SignedAgentContextPlugin {
  const checked = readAndVerifyArtifactFileSignature({ workspace, path: agentContextPluginPath(workspace, agentId),
    artifactKind: AGENT_CONTEXT_PLUGIN_ARTIFACT, requireDomainSeparated: true, maxArtifactBytes: MAX_PLUGIN_BYTES });
  const last = lastWritten(workspace, agentId);
  if (checked.reason === "artifact missing") return checked.signatureExists || last ? { status: "unverified", reason: "the file is gone", anew: true } : { status: "absent" };
  const unverified = (reason: string): SignedAgentContextPlugin => ({ status: "unverified", reason, ...(last?.rules ? {} : { anew: true as const }) });
  if (!checked.valid || checked.artifactBytes === null) return unverified(checked.reason ?? "signature invalid");
  let plugin: AgentContextPluginFile;
  try {
    plugin = agentContextPluginFileSchema.parse(JSON.parse(checked.artifactBytes.toString("utf8")));
  } catch {
    return unverified("not an A4 context plugin");
  }
  if (sha256Hex(plugin.text) !== plugin.sha256) return unverified("text does not match its sha256");
  const fileSha256 = sha256Hex(checked.artifactBytes);
  if (last && last.fileSha256 !== fileSha256) return { status: "unverified", reason: "the plan of the agent wrote another file after this one", anew: true };
  return { status: "verified", plugin, fileSha256 };
}
