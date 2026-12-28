/**
 * Which web sites the commands of an AI may reach. The fence closes all of them. An owner signs a ready group, such as npm, or
 * one site. AMC's filter then lets a command through to exactly this name, and writes a signed row before each connection.
 */
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { managedShellEgressHosts } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { networkToolRefused } from "../residency/checkEgress.js";
import { decideTarget, egressEntry } from "../sandbox/egress/shellEgressProxy.js";
import { reachedList, type ReachedSite } from "../sandbox/egress/reachedList.js";
import { findDeniedCommand, readShellCommand } from "../enforce/shellCommandJudge.js";
import { setFits, setOf, SITE_SETS, type SiteSet } from "../sandbox/egress/siteSets.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { editFence, fenceOf } from "./fenceEdit.js";
import { ListRefusal, type ListChangeInput, type ListEdit } from "./listChange.js";
import { listNotTrusted } from "./listRefusal.js";
import { byName } from "./ruleWords.js";
import { siteName } from "./siteRules.js";

export type SetId = SiteSet["id"];
export const SET_IDS = SITE_SETS.map(({ id }) => id) as [SetId, ...SetId[]];
/** `sets` and `names`: what the person picked. A group goes on or off as a whole. */
export interface CommandSiteEdit { readonly sets?: readonly SetId[] | undefined; readonly names?: readonly string[] | undefined; readonly on: boolean }
export interface CommandSitesView {
  /** The sites in the signed list, without the ones of a whole group. */
  readonly own: readonly string[];
  readonly sets: readonly { readonly id: SetId; readonly title: string; readonly text: string; readonly sites: readonly string[]; readonly on: boolean; readonly fits: boolean }[];
  /** Why no site counts, or null. */
  readonly refusal: string | null;
}

const no = (message: string): ListRefusal => new ListRefusal("NOT_POSSIBLE", message);
const FOR_EXAMPLE = "Name one site, for example registry.npmjs.org.";
const PORT = /:(\d{1,5})$/;

/** `example.org`, `example.org:8443`, or `.example.org` for every name below it. */
function commandSite(text: string): string {
  const typed = text.trim(), below = typed.startsWith("."), port = /^[^/]+$/.test(typed) ? PORT.exec(typed)?.[1] : undefined;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65_535)) throw no("A port is a number from 1 to 65535.");
  if (typed.includes("*") || (below && typed.split(".").filter(Boolean).length < 2)) throw no(FOR_EXAMPLE);
  const host = siteName((port === undefined ? typed : typed.replace(PORT, "")).replace(/^\./, ""));
  return `${below ? "." : ""}${host}${port === undefined || port === "443" ? "" : `:${Number(port)}`}`;
}
const hostOf = (site: string): string => site.replace(/^\./, "").replace(PORT, "");

function assertAllowed(workspace: string, sites: readonly string[]): void {
  const kept = managedShellEgressHosts(loadManagedState(), sites), out = sites.filter((site) => !kept.includes(site));
  if (out.length > 0) throw no(`Your organisation does not allow ${out.join(", ")} for commands.`);
  for (const site of sites) if (networkToolRefused(workspace, `https://${hostOf(site)}/`)) throw no(`The rules about where data may go do not allow ${site}.`);
}

export const editCommandSites = (workspace: string, { sets = [], names = [], on }: CommandSiteEdit): ListEdit => editFence(({ egress }) => {
  const before = egress?.allowHosts ?? [];
  const asked = [...sets.flatMap((id) => SITE_SETS.find((set) => set.id === id)!.sites), ...names.map((name) => on || !before.includes(name.trim()) ? commandSite(name) : name.trim())];
  const change = asked.filter((site) => before.includes(site) !== on);
  if (on) assertAllowed(workspace, change);
  const next = on ? [...before, ...new Set(change)] : before.filter((site) => !change.includes(site));
  if (next.length > 256) throw no("The list holds 256 sites at most.");
  // The list of the file cannot be empty. Without it a command reaches nothing.
  return { egress: next.length === 0 ? undefined : { allowHosts: next } };
}, on ? "Commands may reach this already." : "This is not on the list for commands.");

/** What each package program does when it loads from its sites. A bare `yarn` installs. */
const LOADS: readonly (readonly [SetId, RegExp])[] = [
  ["npm", /^(?:(?:npm|pnpm|bun) (?:install|i|ci|add|update|up|upgrade|dlx|exec|x|create)(?: |$)|yarn(?:$| (?:install|add|up|upgrade|dlx|create)(?: |$))|(?:npx|bunx) )/],
  ["python", /^(?:(?:python3? -m )?pip3? (?:install|download)(?: |$)|uv (?:add|sync|lock|pip install|tool install)(?: |$)|uvx )/],
  ["rust", /^cargo (?:add|fetch|install|update|build|check|test|run)(?: |$)/],
  ["github", /^git (?:fetch|pull|clone|ls-remote)(?: |$)/]
];
/** The group of sites that this command needs and that is closed, for a question about it. Null when there is none, or when nobody could open it here. */
export function closedSetFor(workspace: string, command: string): { readonly id: SetId; readonly title: string } | null {
  try {
    const lines = readShellCommand(command).commands.map(({ words }) => words.join(" ")), found = LOADS.find(([, loads]) => lines.some((line) => loads.test(line)));
    if (found === undefined || (found[0] === "github" && !lines.some((line) => line.includes("https://github.com/")) && !setFits(workspace, SITE_SETS.find(({ id }) => id === "github")!))) return null;
    const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
    if (!signatureValid || config === null) return null;
    fenceOf(config); // throws where commands are off or run elsewhere
    const set = commandSitesView(workspace, config).sets.find(({ id }) => id === found[0])!;
    if (set.on) return null;
    assertAllowed(workspace, set.sites);
    return { id: set.id, title: set.title };
  } catch { return null; }
}

const IN_GIT_FOLDER = /^git (?:add|am|apply|bisect|blame|branch|checkout|cherry-pick|commit|describe|diff(?! --no-index(?: |$))|fetch|log|ls-files|merge|mv|pull|push|rebase|reflog|remote|reset|restore|rev-parse|revert|rm|show|stash|status|switch|tag|worktree)(?: |$)/u;
/** Git begins in a folder above this one. The fence shows a command only this folder, so a step of Git fails here. */
export function gitBeginsAbove(workspace: string, command: string): boolean {
  try {
    const here = realpathSync(workspace), reading = readShellCommand(command);
    if (existsSync(join(here, ".git")) || !findDeniedCommand(IN_GIT_FOLDER, reading) || findDeniedCommand(/^git (?:init|clone)(?: |$)/u, reading)) return false;
    const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
    if (!signatureValid || config === null) return false;
    fenceOf(config); // throws where commands are off or run elsewhere
    for (let at = here; at !== dirname(at); at = dirname(at)) if (existsSync(join(dirname(at), ".git"))) return true;
  } catch { /* Not sure, so AMC says nothing about it. */ }
  return false;
}
export const GIT_ABOVE = "Git begins in a folder above this one. The commands of an AI reach only this folder, so this step would fail. To let an AI use Git here, start AMC in that folder.";

/** The words of a person in a terminal: `npm` is the group, `example.org` a site. */
export function pickedSites(words: readonly string[]): Pick<CommandSiteEdit, "sets" | "names"> {
  const isSet = (word: string): word is SetId => SET_IDS.some((id) => id === word);
  return { sets: words.map((word) => word.toLowerCase()).filter(isSet), names: words.filter((word) => !isSet(word.toLowerCase())) };
}

/** What the owner reads beside the change. */
export const PACKAGES_RUN = "A package can run a program of its own while it is installed. It runs inside the fence too.";
export const aboutSites: NonNullable<ListChangeInput["tried"]> = (before, after) => {
  const [was, is] = [before, after].map((list) => byName(list).get("bash")?.nativeSandbox?.egress?.allowHosts ?? []) as [string[], string[]];
  return is.some((site) => !was.includes(site) && setOf(site) !== undefined && setOf(site)!.id !== "github") ? PACKAGES_RUN : null;
};

export function commandSitesView(workspace: string, list: ToolsConfig): CommandSitesView {
  const fence = byName(list).get("bash")?.nativeSandbox, sites = fence?.egress?.allowHosts ?? [];
  const sets = SITE_SETS.map((set) => ({ id: set.id, title: set.title, text: set.text, sites: set.sites, on: set.sites.every((site) => sites.includes(site)), fits: setFits(workspace, set) }));
  const inSet = new Set(sets.filter(({ on }) => on).flatMap((set) => set.sites)), kept = managedShellEgressHosts(loadManagedState(), sites);
  return { own: sites.filter((site) => !inSet.has(site)), sets, refusal: sites.length > 0 && kept.length === 0 ? "Your organisation closes every web site for commands, so none of these counts." : null };
}

export function sitesNow(workspace: string): CommandSitesView & { readonly wanted: readonly string[] } {
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || config === null) throw new ListRefusal("RULES_NOT_TRUSTED", listNotTrusted(workspace));
  fenceOf(config);
  const { checked, sites } = reachedList(workspace);
  return { ...commandSitesView(workspace, config), wanted: checked ? wantedSites(workspace, sites) : [] };
}
export function siteLines({ sets, own, refusal, wanted }: ReturnType<typeof sitesNow>): string[] {
  const open = sets.filter(({ on }) => on);
  return [...(refusal === null ? [] : [refusal]), ...(open.length + own.length === 0 ? ["Commands reach no web site."] : ["Commands may reach:"]),
    ...open.map(({ title, sites }) => `  ${title} (${sites.join(", ")})`), ...own.map((site) => `  ${site}`),
    ...(wanted.length > 0 ? ["", `Commands wanted to reach in the last 7 days: ${wanted.join(", ")}`] : []),
    "", "Open more, as an owner:", ...sets.filter(({ on }) => !on).map(({ id, text }) => `  amc sandbox sites add ${id.padEnd(8)} ${text}`), "  amc sandbox sites add example.org"];
}

/**
 * The sites that commands wanted to reach and that the signed list still closes, the newest first. They come from the signed rows of
 * AMC's filter and never from what a command printed: a command could print a sentence of AMC with a site of its choice.
 */
export function wantedSites(workspace: string, reached: readonly ReachedSite[]): readonly string[] {
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace), now = config?.tools.allowedTools.find(({ name }) => name === "bash")?.nativeSandbox;
  if (!signatureValid || now === undefined || now.remote !== undefined) return [];
  const wanted = new Set<string>();
  for (const { site, port, by, stopped } of reached) {
    if (by === "web-tool" || stopped === 0 || wanted.size >= 8) continue;
    // A command can ask for one exact host. Only an owner typing a rule may choose a suffix.
    if (!Number.isInteger(port) || port < 1 || port > 65_535 || site.startsWith(".") || site.includes(":")) continue;
    const usual = port === 80 ? 80 : 443; // an entry without a port covers both
    try {
      if (siteName(site) !== site) continue;
      const entry = port === usual ? site : `${site}:${port}`;
      if (!decideTarget(egressEntry(site)!.host, port, usual, [], now.egress?.allowHosts ?? []).allowed) wanted.add(entry);
    } catch { /* An address inside the own network, or a name that no site can have. AMC offers none of them. */ }
  }
  return [...wanted];
}
