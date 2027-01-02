/** The signed rows about the list of tools, the newest first, and the bytes of the earlier lists. */
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import { newestSignedRows } from "../governor/newestSignedRow.js";
import { keptCopy } from "../governor/workingRules.js";
import { readEventPayload } from "../session/eventPayload.js";
import { toolsConfigSchema, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { toolsConfigPath } from "../toolhub/toolhubValidators.js";
import { sha256Hex } from "../utils/hash.js";

export const LIST_STARTED = "WORKSPACE_TOOL_LIST_STARTED", LIST_CHANGED = "WORKSPACE_TOOL_LIST_CHANGED";
const SWITCHED = "WORKSPACE_RULES_SWITCHED", TOOLS = "tools.yaml";
/** ponytail: the newest 50 changes. An older one needs a page of its own, once somebody looks for it. */
export const NEWEST = 50;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const listRow = z.object({ auditType: z.literal(LIST_CHANGED), ownerUserId: z.string(), previousDigest: sha256, digest: sha256, words: z.array(z.string()) });
const switchRow = z.object({ auditType: z.literal(SWITCHED), set: z.union([z.enum(["working", "previous"]), z.object({ kind: z.string() })]), ownerUserId: z.string(),
  files: z.object({ [TOOLS]: z.object({ previous: sha256, working: sha256 }) }) });

/** One change of the list: who, when, the fingerprints before and after, and what changed in words. */
export interface ListRow { readonly at: number; readonly eventId: string; readonly ownerId: string; readonly previous: string; readonly digest: string; readonly words: readonly string[] }

/** Throws when a row does not verify, or when AMC cannot read what it says. */
export function listRows(workspace: string): ListRow[] {
  return newestSignedRows(workspace, [LIST_CHANGED, SWITCHED], NEWEST).flatMap((row): ListRow[] => {
    const payload = readEventPayload(workspace, row);
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) throw new Error("AMC cannot read a signed row about the list of tools.");
    const said = z.union([listRow, switchRow]).parse(JSON.parse(payload.bytes.toString("utf8")));
    const start = { at: row.ts, eventId: row.id, ownerId: said.ownerUserId };
    if (said.auditType === LIST_CHANGED) return [{ ...start, previous: said.previousDigest, digest: said.digest, words: said.words }];
    const { previous, working } = said.files[TOOLS], on = said.set !== "previous";
    return previous === working ? [] : [{ ...start, previous: on ? previous : working, digest: on ? working : previous,
      words: [on ? said.set === "working" ? "An owner switched the working rules on." : "An owner changed the house rules." : "An owner went back to the rules before."] }];
  });
}

/** The list with this fingerprint: the one in force, or the copy AMC kept when it was replaced. Throws when there is none. */
export function listBytes(workspace: string, digest: string): Buffer {
  const now = readFileSync(toolsConfigPath(workspace));
  return sha256Hex(now) === digest ? now : keptCopy(workspace, digest);
}
export const parseList = (bytes: Buffer): ToolsConfig => toolsConfigSchema.parse(YAML.parse(bytes.toString("utf8")));
