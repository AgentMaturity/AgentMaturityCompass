import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { resolveAmcHome } from "../../src/credentials/credentialsPaths.js";
import { skillTreeDigest } from "../../src/skills/skillTree.js";
import { recordSkillReview } from "../../src/skills/skillTrustStore.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { sha256Hex } from "../../src/utils/hash.js";

/** The environment of a person's own process: this suite may itself run under a coding agent, which can accept nothing. */
export const personEnvForTest = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !AGENT_ENV_MARKERS.includes(name)));

/** A skill in the test's own AMC home (`AMC_HOME`), not accepted yet. Returns its folder. */
export function homeSkillForTest(name: string, body: string): string {
  const folder = join(resolveAmcHome(), "skills", name);
  mkdirSync(folder, { recursive: true });
  const directory = realpathSync(folder); // as the catalog names it: a temporary folder of macOS stands behind a link
  writeFileSync(join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture ${name}.\n---\n${body}\n`);
  return directory;
}

/** A person accepts the skill in this folder exactly as it is now. */
export function acceptSkillForTest(workspace: string, directory: string): void {
  const sourcePath = join(directory, "SKILL.md");
  const treeSha256 = skillTreeDigest({ directory, digest: sha256Hex(readFileSync(sourcePath)), sourcePath });
  if (treeSha256 === null) throw new Error("test fixture: the skill folder could not be read");
  recordSkillReview({ name: basename(directory), sourcePath: directory, treeSha256, decision: "accepted" }, workspace, { env: personEnvForTest() });
}
