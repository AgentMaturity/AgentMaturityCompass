import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { isEgressRefusal } from "../residency/checkEgress.js";
import { noWayOut } from "../net/networkFailure.js";
import { StepRefusal } from "../studio/localOwner.js";
import { checkGitPluginSource, isGitRef, NOT_PUBLIC, withFetchedPlugin, type FetchedPlugin, type GitPluginSource, type PickedFiles } from "./pluginGitFetch.js";

/**
 * An address and a version, as a person types or pastes them on a page, and one fetch from there. Without a version it is the newest one. The rules of the
 * fetch are those of pluginGitFetch.ts. This file says them in words for a page. What git or the other computer answered
 * never gets into these words. The caller has asked for the password and written the signed row before it fetches.
 */
export interface GitAddress extends GitPluginSource { readonly host: string;
  /** The folder that a pasted link names, or "". */
  readonly folder: string }
const NOTHING = "Nothing was changed.";
const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} ${NOTHING}`);

/** A link to one version, or to a folder or file in it, as GitHub, GitLab, Bitbucket and Gitea write it. */
const LINK = /^(https:\/\/[^/?#]+\/[^?#]+?)(?:\/-|\/src)?\/(?:commits?|tree|blob|src)\/([0-9a-fA-F]{40})(?:\/([^?#]*))?(?:[?#].*)?$/;
/** The same with the name of a branch or a tag in it. AMC then takes the newest version of that one. */
const BRANCH_LINK = /^(https:\/\/[^/?#]+\/[^/?#]+\/[^?#]+?)(?:\/-)?\/(?:tree|blob)\/([^/?#]+)(?:\/([^?#]*))?(?:[?#].*)?$/;

/** The folder in a link. A link to a SKILL.md means the folder that it stands in. */
function folderIn(rest: string): string {
  let plain = rest;
  try { plain = decodeURIComponent(rest); } catch { /* as it stands */ }
  return plain.replace(/\/+$/, "").replace(/(?:^|\/)SKILL\.md$/, "");
}

/** `kept`: the branch or tag that stands beside an exact version, to look there for a newer one later. */
export function readAddress(typedUrl: string, typedVersion: string, kept = ""): GitAddress {
  const link = LINK.exec(typedUrl.trim()), version = typedVersion.trim().toLowerCase();
  const branch = link === null ? BRANCH_LINK.exec(typedUrl.trim()) : null, folder = folderIn(link?.[3] ?? branch?.[3] ?? "");
  const url = (link?.[1] ?? branch?.[1] ?? typedUrl).trim(), isCommit = /^[0-9a-f]{40}$/.test(version);
  const commit = isCommit ? version : link?.[2]!.toLowerCase() ?? "", ref = (isCommit ? kept : typedVersion.trim()) || branch?.[2];
  if (link !== null && version !== "" && version !== link[2]!.toLowerCase()) throw refuse("ADDON_ADDRESS", "The link and the version name two different versions. Take one of them out.");
  if (!url.startsWith("https://")) throw refuse("ADDON_ADDRESS", "AMC needs an address that begins with https://.");
  if (ref !== undefined && (!isGitRef(ref) || /^[0-9a-f]{7,39}$/.test(ref))) throw refuse("ADDON_VERSION", "AMC cannot read this version. Leave it empty for the newest one, or give the name of a branch or a tag, or the whole commit with 40 letters and digits.");
  try { return { ...checkGitPluginSource(url, commit, ref), folder }; }
  catch (error) {
    const said = error instanceof Error ? error.message : "";
    throw refuse("ADDON_ADDRESS", said === NOT_PUBLIC ? NOT_PUBLIC : said.includes("credentials")
      ? "This address holds a name or a password. Take that out first." : "AMC cannot read this address. Copy it once more from the page of the repository.");
  }
}

/** Why a fetch did not work out, by the words of the part that stopped it. The first one that fits counts. */
const REASONS: readonly (readonly [RegExp, string])[] = [
  [/^AMC needs a public repository/, NOT_PUBLIC],
  [/did not finish: ENOENT/, "AMC needs the program git for this, and this computer does not have it."],
  [/did not finish: ETIMEDOUT/, "The address did not answer in time. Try again later."],
  [/^git fetch .*(?:from proxy after CONNECT|resolve proxy|CONNECT tunnel failed)/is, "The proxy of your company did not let this through. Ask whoever looks after your network."],
  [/^git fetch .*certificate/is, "This computer does not trust the certificate of that address. If your company looks into encrypted traffic, name its certificate file in Settings, This computer."],
  [/^git fetch .*(?:failed to connect|could not resolve|couldn't connect)/is, "AMC does not reach this address. Check it, and check the connection of this computer and its proxy."],
  [/^git fetch/, "AMC could not get this version from there. Check the address and the version. AMC reads repositories, not pages, and only those that everybody may read."],
  [/^the remote answered with/, "The address answered with another version."],
  [/symbolic link|link or special file/, "It holds a link, or another repository inside. AMC takes plain files only."],
  [/more than \d+ files|larger than \d+ bytes|did not finish: ERR_CHILD_PROCESS_STDIO_MAXBUFFER|folder too (?:large|deep)/, "This is more than AMC takes at once: 256 files, 2 MB, and folders 6 levels deep."],
  [/^AMC's home is inside/, "AMC's own folder is inside this workspace, and a fetched copy has to stay outside of it."],
  [/^no \.claude-plugin/, "There is no plugin for Claude Code at the top of this repository."],
  [/^\.claude-plugin/, "AMC cannot read the file that describes this plugin."]
];
let fetching = false;

/** One fetch at a time. The copy is gone afterwards, unless `use` moved it to its place. */
export async function fetchFrom<T>(source: GitPluginSource, workspace: string, use: (fetched: FetchedPlugin) => Promise<T>, pick?: PickedFiles): Promise<T> {
  if (fetching) throw refuse("ADDON_BUSY", "AMC fetches something already. Try again when that is done.");
  fetching = true;
  try { return await withFetchedPlugin(source, resolveAmcHome(), workspace, use, { inServer: true, ...(pick && { pick }) }); }
  catch (error) {
    if (error instanceof StepRefusal) throw error;
    if (isEgressRefusal(error)) throw refuse("ADDON_NOT_FETCHED", "The rules of this workspace do not let AMC ask this address. An owner sees which ways are open under What leaves this computer.");
    const said = error instanceof Error ? error.message : "", way = noWayOut(error);
    if (way !== null) throw refuse("ADDON_NOT_FETCHED", way);
    throw refuse("ADDON_NOT_FETCHED", REASONS.find(([pattern]) => pattern.test(said))?.[1] ?? "AMC could not take this.");
  } finally { fetching = false; }
}
