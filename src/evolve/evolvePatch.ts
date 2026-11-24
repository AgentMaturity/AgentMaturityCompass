/**
 * HP-37: the one edit an evolution loop may make, and the checks it passes before anything runs it.
 *
 * `amc.evolve-patch/v1` replaces the persona (the order-0 slot of the system prompt, harness part `run.systemPrompt`).
 * No other part is editable. A persona is refused when it is empty or over 16 KiB, when the untrusted-text scan finds
 * anything (hidden characters, hidden comments, override or exfiltration wording), when it holds a secret, when it
 * names the evaluation's attempt folder placeholder, or when the production prompt composer refuses it (a variable
 * other than `agent_id`, `harness_version` and `workspace_name`). The refusal code never depends on held-out content.
 */
import { z } from "zod";
import { agentPromptProfile, buildAgentPromptRegistry } from "../prompt/agentPromptProfile.js";
import { renderPrompt } from "../prompt/assembly/interpolate.js";
import { scanUntrustedText } from "../shield/injection/untrustedTextScan.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const MAX_PERSONA_BYTES = 16 * 1024;
export const EDITABLE_PARTS = ["run.systemPrompt"] as const;

export const evolvePatchSchema = z.strictObject({
  schema: z.literal("amc.evolve-patch/v1"),
  part: z.enum(EDITABLE_PARTS),
  op: z.literal("replace"),
  text: z.string().min(1),
  rationale: z.string().max(1024)
});
export type EvolvePatch = z.infer<typeof evolvePatchSchema>;

export type PersonaRefusal = "persona-empty" | "persona-too-large" | "persona-untrusted-text" | "persona-secret" | "persona-task-folder" | "persona-unknown-variable";

export const personaDigest = (persona: string): string => sha256Hex(Buffer.from(persona, "utf8"));
export const patchDigest = (patch: EvolvePatch): string => sha256Hex(canonicalize(patch));

/** Composes the persona with the production prompt composer, exactly as a native run would; refuses what production refuses. */
export function composePersona(workspace: string, agentId: string, persona: string): string {
  return renderPrompt(buildAgentPromptRegistry(agentPromptProfile({ workspace, agentId, persona, contextPlugins: [] })).assemble());
}

/** Why a persona may not be run, or null. */
export function personaRefusal(workspace: string, agentId: string, persona: string): PersonaRefusal | null {
  if (persona.trim().length === 0) return "persona-empty";
  if (Buffer.byteLength(persona, "utf8") > MAX_PERSONA_BYTES) return "persona-too-large";
  if (scanUntrustedText(persona, "context-file").length > 0) return "persona-untrusted-text";
  if (secretRegions(persona).length > 0) return "persona-secret";
  if (persona.includes("{{taskDir}}")) return "persona-task-folder";
  try { composePersona(workspace, agentId, persona); } catch { return "persona-unknown-variable"; } // the only refusal the composer has for a persona
  return null;
}

export const PERSONA_REFUSAL_TEXT: Readonly<Record<PersonaRefusal, string>> = {
  "persona-empty": "the persona is empty",
  "persona-too-large": `the persona is over ${MAX_PERSONA_BYTES} bytes`,
  "persona-untrusted-text": "the persona holds hidden characters, a hidden comment or override wording",
  "persona-secret": "the persona holds what looks like a secret",
  "persona-task-folder": "the persona names {{taskDir}}, which only the evaluation envelope may hold",
  "persona-unknown-variable": "the production prompt composer refuses the persona (only {{agent_id}}, {{harness_version}} and {{workspace_name}} may be used)"
};

/** The patch in the last fenced JSON block of an editor reply, or null when there is none or it does not parse. */
export function parsePatchReply(reply: string): EvolvePatch | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)];
  const last = blocks.at(-1)?.[1];
  if (last === undefined) return null;
  try { const parsed = evolvePatchSchema.safeParse(JSON.parse(last)); return parsed.success ? parsed.data : null; } catch { return null; } // an unparseable block is no patch
}
