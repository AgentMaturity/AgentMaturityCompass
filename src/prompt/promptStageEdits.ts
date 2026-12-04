import { join, relative } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import type { TraceReviewCredential } from "../casebooks/traceReviewIdentity.js";
import { personaRefusal, PERSONA_REFUSAL_TEXT } from "../evolve/evolvePatch.js";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { assertOrgPairsCurrent, captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { ensureContainedDir, listContainedDir, readContained, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { CompiledPromptPack } from "./promptCompiler.js";
import { assertPromptLessonsCurrent } from "./promptLessonTransfer.js";
import { runPromptLint } from "./promptLint.js";
import { capturePromptPackAuthority, signCompiledPromptArchive } from "./promptPackAsync.js";
import { authoredPromptSchema } from "./promptPackSchema.js";
import { promptPolicySchema } from "./promptPolicySchema.js";
import { promptPolicyPath, promptSnapshotsDir } from "./promptPolicyStore.js";
import { checkedStagePack, managedSnapshotName, promptStageHistory, promptStageOperator } from "./promptStages.js";

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const maxBytes = 16 * 1024 * 1024;
const suffix = (instructions: string) => "\n\nOperator instructions\n" + instructions;

function snapshotDir(workspace: string, agent: string) {
  return relative(workspace, promptSnapshotsDir(workspace, identifier.parse(agent)));
}
export function stageSnapshotPath(workspace: string, agent: string, name: string) {
  return join(snapshotDir(workspace, agent), z.string().max(96).regex(managedSnapshotName).parse(name));
}
export function listStageSnapshots(workspace: string, session: TraceReviewCredential, agent: string) {
  promptStageOperator(workspace, session);
  return listContainedDir(workspace, snapshotDir(workspace, agent)).filter(name => managedSnapshotName.test(name)).sort();
}
function editSource(workspace: string, session: TraceReviewCredential, agent: string, stage: string, name: string) {
  if (!name.startsWith("event:")) return { path: stageSnapshotPath(workspace, agent, name), digest: null };
  const event = sha.parse(name.slice(6));
  const match = promptStageHistory(workspace, session, agent, stage).find(record => record.event === event);
  if (!match) throw Error("The stage event is unavailable.");
  return { path: ".amc/prompt/stages/objects/" + sha.parse(match.transition.packSha256) + ".amcprompt", digest: match.transition.packSha256 };
}
export function readStageSnapshot(workspace: string, session: TraceReviewCredential, agent: string, stage: string, name: string) {
  promptStageOperator(workspace, session);
  const source = editSource(workspace, session, agent, stage, name);
  const data = checkedStagePack(workspace, agent, readContained(workspace, source.path, maxBytes));
  if (source.digest && source.digest !== data.sha256) throw Error("Archived prompt pack changed.");
  promptStageOperator(workspace, session);
  return { snapshot: name, sha256: data.sha256, packId: data.pack.packId, systemMessage: data.providerFiles.generic.systemMessage,
    instructions: data.authoring?.instructions ?? "", parentSha256: data.authoring?.parentSha256 ?? null };
}

/** Save a new signed snapshot. Both CLI latest and every release pointer have their own publication operation. */
export async function editStageSnapshot(workspace: string, session: TraceReviewCredential, agent: string, stage: string,
  input: { snapshot: string; parentSha256: string; instructions: string }) {
  const author = promptStageOperator(workspace, session);
  const source = editSource(workspace, session, agent, stage, input.snapshot);
  const parent = source.path;
  if (source.digest && source.digest !== input.parentSha256) throw Error("The selected snapshot changed.");
  const authoring = authoredPromptSchema.parse({ schema: "amc.prompt-pack-edit/v1", author, parentSha256: sha.parse(input.parentSha256),
    instructions: input.instructions.replace(/\r\n?/g, "\n") });
  if (Buffer.from(authoring.instructions, "utf8").toString("utf8") !== authoring.instructions || /\{\{[a-z][a-z0-9_]*\}\}/.test(authoring.instructions))
    throw Error("Use valid rendered Unicode instructions.");
  const refusal = personaRefusal(workspace, agent, authoring.instructions);
  if (refusal) throw Error(PERSONA_REFUSAL_TEXT[refusal]);
  const revision = sha256Hex(canonicalize(authoring)), name = "edited-" + revision + ".amcprompt";
  const dest = stageSnapshotPath(workspace, agent, name);
  return withControlFileLockAsync({ root: ensureContainedDir(workspace, snapshotDir(workspace, agent)), name: "edit", operation: async () => {
    const bytes = readContained(workspace, parent, maxBytes);
    if (sha256Hex(bytes) !== authoring.parentSha256) throw Error("The selected snapshot changed.");
    const base = checkedStagePack(workspace, agent, bytes);
    const policyPath = promptPolicyPath(workspace), policyPair = captureOrgPairs([policyPath]);
    const policyBytes = orgPairBytes(policyPair, policyPath), policySignature = orgPairBytes(policyPair, policyPath + ".sig");
    if (!policyBytes || !policySignature || sha256Hex(policyBytes) !== base.pack.bindings.promptPolicySha256 ||
        !verifyAuditorSignatureBytes(workspace, "BUNDLE", policyBytes, policySignature).valid)
      throw Error("Build a base snapshot with the current signed prompt policy.");
    const policy = promptPolicySchema.parse(YAML.parse(policyBytes.toString("utf8")));
    const assertCurrent = () => {
      if (promptStageOperator(workspace, session) !== author) throw Error("Prompt author access changed.");
      assertOrgPairsCurrent(policyPair);
      if (sha256Hex(readContained(workspace, parent, maxBytes)) !== authoring.parentSha256) throw Error("The selected snapshot changed.");
      assertPromptLessonsCurrent(workspace, agent, base.pack.checkpoints.lessonTransfer);
    };
    assertCurrent();
    const existing = readContainedOrNull(workspace, dest, maxBytes);
    if (existing) {
      const prior = checkedStagePack(workspace, agent, existing);
      if (prior.pack.packId !== "pp_edit_" + revision) throw Error("Stored revision differs from its expected identity.");
      return { snapshot: name, sha256: prior.sha256, packId: prior.pack.packId };
    }
    const authority = capturePromptPackAuthority(workspace, assertCurrent, false);
    const providerFiles = base.providerFiles;
    const edit = (value: string) => {
      if (base.authoring) {
        const old = suffix(base.authoring.instructions);
        if (!value.endsWith(old)) throw Error("The signed provider text differs from its authored section.");
        value = value.slice(0, -old.length);
      }
      return value + suffix(authoring.instructions);
    };
    for (const provider of ["openai", "xai", "openrouter", "generic"] as const) providerFiles[provider].systemMessage = edit(providerFiles[provider].systemMessage);
    providerFiles.anthropic.system = edit(providerFiles.anthropic.system);
    providerFiles.gemini.systemInstruction = edit(providerFiles.gemini.systemInstruction);
    const bindings = { ...base.pack.bindings, providerFilesSha256: sha256Hex(canonicalize(providerFiles)) };
    const pack = { ...base.pack, packId: "pp_edit_" + revision, generatedTs: Date.now(), bindings };
    const lint = runPromptLint({ pack, providerFiles, policy });
    if (lint.status !== "PASS" || (pack.checkpoints.lessonTransfer &&
        redactSecrets(canonicalize({ pack, providerFiles }), () => "[REDACTED]").findings.length > 0)) throw Error("The edited prompt did not pass workspace lint.");
    const compiled: CompiledPromptPack = { pack, providerFiles, authoring, lint, hashes: { cgxPackSha256: bindings.cgxPackSha256,
      policySha256: bindings.promptPolicySha256, bankSha256: bindings.bankSha256, canonSha256: bindings.canonSha256,
      mechanicTargetsSha256: bindings.mechanicTargetsSha256 ?? null } };
    const signed = await signCompiledPromptArchive(workspace, { compiled, assertCurrent }, authority, () => {});
    const admitted = checkedStagePack(workspace, agent, signed.bytes);
    signed.assertCurrent();
    writeContained(workspace, dest, signed.bytes, 0o600);
    return { snapshot: name, sha256: admitted.sha256, packId: admitted.pack.packId };
  } });
}
