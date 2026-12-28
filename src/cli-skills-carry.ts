import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { resolveAmcHome } from "./credentials/credentialsPaths.js";
import { appendOpsAuditEvent } from "./ops/audit.js";
import { readAddress } from "./skills/gitAddress.js";
import { fetchRow, type AddonStep } from "./skills/pluginDesk.js";
import { withFetchedPlugin, type FetchedPlugin, type PickedFiles } from "./skills/pluginGitFetch.js";
import { lookAtSkills, planTaking, refuseTaking, skillCards, skillFolders } from "./skills/skillFetch.js";
import { lookAtNewer, planNewer, skillsFromAddresses, skillToRenew } from "./skills/skillNewer.js";
import { packSkill } from "./skills/skillGive.js";
import { refuseBeforeDeciding } from "./skills/skillSteps.js";
import type { PersonCheck } from "./cli-skills-commands.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** `amc skills get` and `amc skills save`: a skill from an address, and one as a file. The page Skills does the same (src/api/skillsCarry.ts). */
const clean = escapeTerminalControls;
const writeRow = ({ auditType, payload }: AddonStep["row"]): void => {
  appendOpsAuditEvent({ workspace: process.cwd(), auditType, severity: "MEDIUM", payload: { by: "terminal", username: null, ...payload } });
};

const AMC_ASKS = "(nothing from there is started)";
type FileChange = { readonly path: string; readonly how: "new" | "changed" | "gone" };
const day = (date: string): string => date === "" ? "" : `, made on ${date.slice(0, 10)}`;
export const changedLines = (changed: readonly FileChange[]): string[] => changed.slice(0, 40).map(({ path, how }) => `  ${how === "changed" ? "changed" : how === "new" ? "new    " : "gone   "}  ${clean(path)}`)
  .concat(changed.length > 40 ? [`  and ${changed.length - 40} more`] : []);

/** The newest version of one skill, or of all that came from an address, one after the other. */
async function update(name: string | undefined, person: PersonCheck): Promise<void> {
  const workspace = process.cwd(), names = name === undefined ? skillsFromAddresses() : [name];
  refuseTaking(workspace);
  if (names.length === 0) throw new Error("No skill here came from an address that AMC knows. Take one with: amc skills get <address>");
  const wanted = names.map(one => skillToRenew(workspace, one)), hosts = [...new Set(wanted.map(one => one.source.host))];
  const ask = async (word: string, what: string): Promise<void> => { const refused = await person(workspace, word, what, "amc skills update"); if (refused !== null) throw new Error(refused); };
  await ask("look", `ask ${hosts.map(clean).join(", ")} for the newest version of ${names.map(clean).join(", ")} ${AMC_ASKS}`);
  const withCopy = async <T>({ source, pick }: (typeof wanted)[number], use: (fetched: FetchedPlugin) => T): Promise<T> => {
    writeRow(fetchRow(source, "skill"));
    return withFetchedPlugin(source, resolveAmcHome(), workspace, async fetched => use(fetched), { pick });
  };
  const newer: { name: string; version: string; digest: string }[] = [], failed: string[] = [];
  for (const one of wanted) {
    const called = one.entry.card.name;
    try {
      const found = await withCopy(one, fetched => lookAtNewer(one, fetched));
      if (found.digest === null) { console.log(`${clean(called)}: you have the newest version.`); continue; }
      console.log([`${clean(called)}: version ${found.version.slice(0, 12)}${day(found.date)}`, ...changedLines(found.changed), ...found.text.split("\n").slice(2).map(clean), ...found.notes.map(clean)].join("\n"));
      newer.push({ name: called, version: found.version, digest: found.digest });
    } catch (error) { failed.push(`${clean(called)}: ${error instanceof Error ? error.message : "AMC could not look."}`); }
  }
  if (newer.length > 0) {
    await ask("take", `take the newest version of ${newer.map(one => clean(one.name)).join(", ")}; the one from before stays among the removed skills`);
    for (const { name: called, version, digest } of newer) {
      try {
        const one = skillToRenew(workspace, called, version);
        await withCopy(one, fetched => { const { step } = planNewer(one, fetched, digest); writeRow(step.row); step.run(); });
        console.log(`${clean(called)} is here in its newest version and waits for your reading. Read it with: amc skills review ${clean(called)}`);
      } catch (error) { failed.push(`${clean(called)}: ${error instanceof Error ? error.message : "AMC could not take it."}`); }
    }
  }
  if (failed.length > 0) throw new Error(failed.join("\n"));
}

async function get(address: string, names: readonly string[], opts: { commit?: string; path?: string }, person: PersonCheck): Promise<void> {
  const workspace = process.cwd();
  refuseTaking(workspace);
  const linked = readAddress(address, opts.commit ?? ""), asked = opts.path === undefined ? linked : { ...linked, folder: opts.path }, pick = skillCards(asked);
  const ask = async (word: string, what: string): Promise<void> => { const refused = await person(workspace, word, what, "amc skills get"); if (refused !== null) throw new Error(refused); };
  const withCopy = async <T>(source: typeof asked, use: (fetched: FetchedPlugin) => T, files: PickedFiles): Promise<T> => {
    writeRow(fetchRow(source, "skill"));
    return withFetchedPlugin(source, resolveAmcHome(), workspace, async fetched => use(fetched), { pick: files });
  };
  await ask(asked.host, `ask ${clean(asked.host)} for the skills in ${clean(asked.url)}, ${asked.commit === "" ? `the newest version${asked.ref === undefined ? "" : ` of ${clean(asked.ref)}`}` : asked.commit} ${AMC_ASKS}`);
  const { skills, more, version, date } = await withCopy(asked, fetched => lookAtSkills(fetched, asked, pick, workspace), pick), source = { ...asked, commit: version };
  console.log(`Version ${version}${day(date)}`);
  for (const one of skills) console.log(`${clean(one.name)}: ${one.why === null ? clean(one.about) : `stays there. ${clean(one.why)}`}`);
  if (more > 0) console.log(`And ${more} more. Name a folder with --path to see them.`);
  const fit = skills.filter(one => one.why === null), wanted = names.length > 0 ? fit.filter(one => names.includes(one.name)) : fit;
  const missing = names.find(name => !fit.some(one => one.name === name));
  if (missing !== undefined) throw new Error(`AMC cannot take a skill named ${clean(missing)} from there. Nothing was changed.`);
  if (wanted.length === 0) throw new Error("There is nothing in it that AMC can take. Nothing was changed.");
  if (wanted.length > 1 && names.length === 0) {
    console.log("Say which ones, by adding their names to the same command. For example: amc skills get <address> " + clean(wanted[0]!.name));
    return;
  }
  await ask("take", `take ${wanted.map(one => clean(one.name)).join(", ")}`);
  const chosen = wanted.map(one => one.folder);
  const { taken, left } = await withCopy(source, fetched => {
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
  skills.command("get <address> [names...]").description("Take skills from a repository, the newest version or the one that you name; each one waits until you read it")
    .option("--commit <version>", "a commit with 40 letters and digits, a branch or a tag; without it, the newest version").option("--path <folder>", "look only in this folder of the repository")
    .action(async (address: string, names: string[], opts: { commit?: string; path?: string }) => { await get(address, names, opts, person).catch(fail); });
  skills.command("update [name]").description("Look for a newer version of a skill that came from an address, show what is different, and take it after your yes; without a name, all of them")
    .action(async (name: string | undefined) => { await update(name, person).catch(fail); });
  skills.command("save <name>").description("Save a skill as one file in this folder, to give it to somebody; refused when it holds a key")
    .action((name: string) => { try { save(name); } catch (error) { fail(error); } });
}
