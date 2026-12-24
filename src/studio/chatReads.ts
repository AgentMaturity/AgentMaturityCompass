import { canonicalImportRefusal } from "../prompt/context/instructionImports.js";
import type { SearchResult, SearchWorkerInput } from "../tools/builtin/grepWorker.js";
import { searchInWorker } from "../tools/builtin/searchTools.js";

const MOST_FILES = 5_000, AT_ONCE = 250;
export interface FolderFiles { readonly files: readonly string[]; readonly more: boolean }

/**
 * The names of the files that a person can put into a message, newest first, or null when the folder could not be searched.
 * Names only: the AI reads a file with its own tool, under the signed rules. The search runs in a thread of its own and leaves
 * out what .gitignore names, links and build folders. A file that can hold keys or passwords is dropped here.
 */
export async function folderFiles(workspace: string,
  search: (input: SearchWorkerInput) => SearchResult | Promise<SearchResult> = searchInWorker): Promise<FolderFiles | null> {
  const found = await search({ kind: "glob", workspace,
    args: { pattern: "**", includeIgnored: false, sortBy: "mtime", timeoutMs: 10_000, maxResults: MOST_FILES } });
  if (!found.ok) return null;
  // The search writes its remarks as lines that begin with [amc: and puts them after the names.
  const lines = found.output.split("\n"), remarks = lines.filter(line => line.startsWith("[amc:"));
  const names = lines.filter(line => line !== "" && !line.startsWith("[amc:")), files: string[] = [];
  for (let at = 0; at < names.length; at += AT_ONCE) {
    files.push(...names.slice(at, at + AT_ONCE).filter(name => canonicalImportRefusal(workspace, name) === null));
    await new Promise(resolve => setImmediate(resolve)); // an answer that is being written goes on meanwhile
  }
  return { files, more: remarks.some(line => !line.startsWith("[amc: no files match")) };
}
