import { governedSkillCatalog, type HeldSkill } from "../skills/skillTiers.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import type { AgentLoopCliIo, RunOptions } from "../cli-agent-options.js";

/** Inspect discovery without composing a session or selecting a provider. */
export function showSkillCatalogSelection(opts: RunOptions, io: AgentLoopCliIo): boolean {
  if (opts.listSkills === undefined) return false;
  let roots: string[];
  try { roots = workspaceSkillRoots(process.cwd(), opts.credentialsHome); }
  catch (error) {
    const reason = error instanceof Error ? error.message : "Skill root discovery is incomplete.";
    if (opts.json) io.log(JSON.stringify({ ok: false, reason, observation: { version: 1, complete: false } }));
    else io.error(reason);
    io.fail(); return true;
  }
  const catalog = governedSkillCatalog(roots);
  const selected = typeof opts.listSkills === "string" ? catalog.skills.find(skill => skill.name === opts.listSkills) : undefined;
  const reason = typeof opts.listSkills === "string" && selected === undefined
    ? `No admitted skill named "${opts.listSkills}". Review discovery problems and the available names.` : undefined;
  const result = { ok: reason === undefined && catalog.observation.complete, ...(reason === undefined ? {} : { reason }),
    observation: catalog.observation, problems: catalog.problems,
    ...(selected === undefined ? { skills: catalog.skills.map(skill => ({ name: skill.name, kind: skill.kind, description: skill.description,
      sourcePath: skill.sourcePath, digest: skill.digest, modelInvocation: skill.disableModelInvocation !== true, ...governanceFields(skill.governance),
      ...(skill.argumentHint === undefined ? {} : { argumentHint: skill.argumentHint }),
      ...(skill.disallowedTools === undefined ? {} : { disallowedTools: skill.disallowedTools }),
      ...(skill.allowedTools === undefined ? {} : { allowedToolsReportedOnly: skill.allowedTools }),
      ...(skill.model === undefined ? {} : { modelReportedOnly: skill.model }) })), held: catalog.held.map(heldFields) } : { skill: selected }) };
  if (opts.json) io.log(JSON.stringify(result, null, 2));
  else {
    io.log(`Skill discovery: ${catalog.observation.complete ? "complete" : "incomplete"}; observation ${catalog.observation.digest}`);
    for (const skill of catalog.skills) io.log(`${skill.name}${skill.argumentHint === undefined ? "" : ` ${skill.argumentHint}`}: ${skill.description} (${skill.kind}; ${skill.sourcePath}; sha256 ${skill.digest})`);
    for (const problem of catalog.problems) io.error(`${problem.sourcePath}: ${problem.reason}`);
    for (const held of catalog.held) io.log(`${cleanLabel(held.name)}: not loaded (${held.state}): ${held.reason} (${cleanLabel(held.sourcePath)})`);
    if (selected !== undefined) io.log(selected.body);
    if (reason !== undefined) io.error(reason);
  }
  if (reason !== undefined || !catalog.observation.complete) io.fail();
  return true;
}

/** HP-29: where a skill came from and its tier, for the listing. */
function governanceFields(governance: HeldSkill["governance"]): Record<string, unknown> {
  return { tier: governance.tier, scope: governance.scope, treeSha256: governance.treeSha256, origin: governance.origin,
    ...(governance.shadows.length === 0 ? {} : { shadows: governance.shadows }) };
}

/** A held skill in the listing: its name, source, state and AMC's reason; never its description or body. */
function heldFields(held: HeldSkill): Record<string, unknown> {
  return { name: held.name, kind: held.kind, sourcePath: held.sourcePath, state: held.state, reason: held.reason, ...governanceFields(held.governance) };
}
