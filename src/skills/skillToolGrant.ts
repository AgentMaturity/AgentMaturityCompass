/**
 * The tool with which an AI starts a skill by itself (`skill.load`), in the signed list of tools: is it there, and adding
 * it on the word of an owner. Everything else in the list stays, comments too. A list that does not verify is never signed.
 */
import { existsSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { StepRefusal } from "../studio/localOwner.js";
import { loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import { toolsConfigSchema, type ToolDefinition } from "../toolhub/toolsSchema.js";
import { sha256Hex } from "../utils/hash.js";

export const SKILL_TOOL: ToolDefinition = { name: "skill.load", actionClass: "READ_ONLY" } as ToolDefinition;

export type SkillToolState = "listed" | "missing" | "unverified";
export function skillToolState(workspace: string): SkillToolState {
  const { config } = loadVerifiedToolsConfigSnapshot(workspace);
  return config === null ? "unverified" : config.tools.allowedTools.some(tool => tool.name === SKILL_TOOL.name) ? "listed" : "missing";
}

const unverified = (): StepRefusal => new StepRefusal(409, "SKILL_TOOL_LIST_UNVERIFIED",
  "The signed list of tools does not verify, so AMC adds nothing to it. In a terminal, run amc tools verify.");

interface SkillToolGrant { readonly before: string; readonly after: string; readonly publish: () => Promise<void> }

/** Works out the new list, reading only. Null when the tool stands in it already. `publish` signs and writes it. */
export function planSkillTool(workspace: string): SkillToolGrant | null {
  const file = toolsConfigPath(workspace);
  const { config, digestSha256: before } = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  if (config === null || before === null || !existsSync(file)) throw unverified();
  if (config.tools.allowedTools.some(tool => tool.name === SKILL_TOOL.name)) return null;
  const changed = (): StepRefusal => new StepRefusal(409, "SKILL_TOOL_LIST_CHANGED", "The list of tools changed meanwhile, so AMC added nothing to it. Open the list again.");
  const text = readFileSync(file);
  if (sha256Hex(text) !== before) throw changed();
  const doc = YAML.parseDocument(text.toString("utf8"));
  const names = (value: unknown): string[] => toolsConfigSchema.parse(value).tools.allowedTools.map(tool => tool.name);
  let bytes: Buffer;
  try {
    doc.addIn(["tools", "allowedTools"], doc.createNode(SKILL_TOOL));
    bytes = Buffer.from(doc.toString(), "utf8");
    // Read back: the same tools as before, and this one at the end.
    if (doc.errors.length > 0 || names(YAML.parse(bytes.toString("utf8"))).join("\n") !== [...config.tools.allowedTools.map(tool => tool.name), SKILL_TOOL.name].join("\n")) throw unverified();
  } catch {
    throw new StepRefusal(409, "SKILL_TOOL_LIST_UNREADABLE", "AMC cannot add a line to the list of tools as it is written. Add skill.load to .amc/tools.yaml yourself, then run amc tools sign.");
  }
  const unchanged = (): void => {
    const now = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
    if (!now.signatureValid || now.digestSha256 !== before) throw changed();
  };
  return { before, after: sha256Hex(bytes), publish: async () => { unchanged(); (await prepareToolsConfigPair(workspace, bytes, { assertInputsCurrent: unchanged })).publish(); } };
}
