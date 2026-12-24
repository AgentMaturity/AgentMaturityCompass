import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { resolveAmcHome } from "./credentials/credentialsPaths.js";
import { appendOpsAuditEvent } from "./ops/audit.js";
import { readAddress } from "./skills/gitAddress.js";
import { fetchRow, type AddonStep } from "./skills/pluginDesk.js";
import { withFetchedPlugin, type FetchedPlugin, type PickedFiles } from "./skills/pluginGitFetch.js";
import { lookAtSkills, planTaking, refuseTaking, skillCards, skillFolders } from "./skills/skillFetch.js";
import { packSkill } from "./skills/skillGive.js";
import { refuseBeforeDeciding } from "./skills/skillSteps.js";
import type { PersonCheck } from "./cli-skills-commands.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** `amc skills get` and `amc skills save`: a skill from an address, and one as a file. The page Skills does the same (src/api/skillsCarry.ts). */
const clean = escapeTerminalControls;
const writeRow = ({ auditType, payload }: AddonStep["row"]): void => {
  appendOpsAuditEvent({ workspace: process.cwd(), auditType, severity: "MEDIUM", payload: { by: "terminal", username: null, ...payload } });
};

async function get(address: string, names: readonly string[], opts: { commit?: string; path?: string }, person: PersonCheck): Promise<void> {
  const workspace = process.cwd();
  refuseTaking(workspace);
  const linked = readAddress(address, opts.commit ?? ""), source = opts.path === undefined ? linked : { ...linked, folder: opts.path }, pick = skillCards(source);
  const ask = async (word: string, what: string): Promise<void> => { const refused = await person(workspace, word, what, "amc skills get"); if (refused !== null) throw new Error(refused); };
  const withCopy = async <T>(use: (fetched: FetchedPlugin) => T, files: PickedFiles): Promise<T> => {
    writeRow(fetchRow(source, "skill"));
    return withFetchedPlugin(source, resolveAmcHome(), workspace, async fetched => use(fetched), { pick: files });
  };
  await ask(source.host, `ask ${clean(source.host)} for the skills in ${clean(source.url)} at ${source.commit} (nothing from there is started)`);
  const { skills, more } = await withCopy(fetched => lookAtSkills(fetched, source, pick, workspace), pick);
  for (const one of skills) console.log(`${clean(one.name)}: ${one.why === null ? clean(one.about) : `stays there. ${clean(one.why)}`}`);
  if (more > 0) console.log(`And ${more} more. Name a folder with --path to see them.`);
  const fit = skills.filter(one => one.why === null), wanted = names.length > 0 ? fit.filter(one => names.includes(one.name)) : fit;
  const missing = names.find(name => !fit.some(one => one.name === name));
  if (missing !== undefined) throw new Error(`AMC cannot take a skill named ${clean(missing)} from there. Nothing was changed.`);
  if (wanted.length === 0) throw new Error("There is nothing in it that AMC can take. Nothing was changed.");
  if (wanted.length > 1 && names.length === 0) {
    console.log("Say which ones, by adding their names to the same command. For example: amc skills get <address> --commit <version> " + clean(wanted[0]!.name));
    return;
  }
  await ask("take", `take ${wanted.map(one => clean(one.name)).join(", ")}`);
  const chosen = wanted.map(one => one.folder);
  const { taken, left } = await withCopy(fetched => {
    const plan = planTaking(fetched, source, chosen, workspace);
    for (const { step } of plan.taken) { writeRow(step.row); step.run(); }
    return plan;
  }, skillFolders(source, chosen));
  for (const { name, notes } of taken) console.log([`${clean(name)} is here and waits for your reading. Read it with: amc skills review ${clean(name)}`, ...notes.map(clean)].join("\n  "));
  if (left.length > 0) throw new Error(left.map(one => `${clean(one.name)} stays there. ${clean(one.why)}`).join("\n"));
}

function save(name: string): void {
  refuseBeforeDeciding(process.cwd(), "Nothing was saved.");
  const { file, bytes, warnings, row } = packSkill(process.cwd(), name), place = join(process.cwd(), file);
  writeRow(row);
  try { writeFileSync(place, bytes, { flag: "wx", mode: 0o600 }); }
  catch (error) { throw (error as NodeJS.ErrnoException).code === "EEXIST" ? new Error(`${clean(place)} is there already. Move it, then try again. Nothing was saved.`) : error; }
  console.log(`Saved ${clean(place)}`);
  for (const warning of warnings) console.log(warning);
  if (warnings.length > 0) console.log("Look at these places before you give the file to somebody.");
}

export function registerSkillCarryCommands(skills: Command, person: PersonCheck, fail: (error: unknown) => void): void {
  skills.command("get <address> [names...]").description("Take skills from a repository at one exact version; each one waits until you read it")
    .option("--commit <version>", "the full 40-character commit id; a link to one commit holds it already").option("--path <folder>", "look only in this folder of the repository")
    .action(async (address: string, names: string[], opts: { commit?: string; path?: string }) => { await get(address, names, opts, person).catch(fail); });
  skills.command("save <name>").description("Save a skill as one file in this folder, to give it to somebody; refused when it holds a key")
    .action((name: string) => { try { save(name); } catch (error) { fail(error); } });
}
