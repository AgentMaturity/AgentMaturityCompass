import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

const answerWorkspaces = new WeakMap<object, string>();

/** Says which workspace an HTTP answer belongs to, for answerJson. */
export function bindAnswerWorkspace(response: object, workspace: string): void {
  answerWorkspaces.set(response, workspace);
}

/** The folder as given and as the disk names it (on a Mac `/var/...` is `/private/var/...`), the longer one first. */
function workspaceRoots(workspace: string): string[] {
  const given = resolve(workspace);
  let real = given;
  try {
    real = realpathSync(given);
  } catch {
    // A folder that is gone keeps the name it was given.
  }
  return [...new Set([real, given])].filter((root) => dirname(root) !== root).sort((a, b) => b.length - a.length);
}

/** `text` with every file under `root` named from it. A folder whose name only begins like `root` is another folder. */
function namedFrom(root: string, text: string): string {
  return text.split(root).reduce((before, after) => {
    if (after.startsWith(sep)) return before + after.slice(sep.length);
    return `${before}${/^\.?[\p{L}\p{N}_-]/u.test(after) ? root : "the workspace folder"}${after}`;
  });
}

/** Tool failures can reach an AI before any HTTP response is built. */
export function workspaceErrorText(workspace: string, text: string): string {
  return workspaceRoots(workspace).reduce((left, root) => namedFrom(root, left), text);
}

/** The fields of an answer that name files or folders, one or a list of them. */
const FILE_FIELD = /(?:path|file|dir|root|ref|snapshot|workspace)s?$/i;

/** What AMC makes in a workspace: two folders, team runs write to the second one, and the file of `amc ci init`. */
const OWN_PLACES = [".amc", "AMC_OS", join(".github", "workflows", "amc.yml")];

/** What such a field says: `.amc/...` for one of AMC's own files, the folder's name for the workspace, anything else as it is. */
function shownName(roots: readonly string[], key: string, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (key === "workspace" && roots.includes(value)) return basename(value);
  const root = roots.find((folder) => OWN_PLACES.some((own) => `${value}${sep}`.startsWith(`${folder}${sep}${own}${sep}`)));
  return root === undefined ? value : value.slice(root.length + 1).replaceAll(sep, "/");
}

/** `value` with the text of its `field` told by `tell`; an entry of a list may be the text itself. */
function told(value: unknown, field: string, tell: (text: string) => string): unknown {
  if (typeof value === "string") return tell(value);
  const text = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[field] : undefined;
  return typeof text === "string" ? { ...(value as object), [field]: tell(text) } : value;
}

/**
 * The JSON of an HTTP answer. It does not say where the workspace lies on this computer: a field that names one of AMC's
 * own files reads `.amc/...`, and the text of an error, an entry of an `errors` list and the file that a verifier checked
 * (`artifact.path`) are named from the workspace folder.
 */
export function answerJson(response: object, status: number, body: unknown): string {
  const text = JSON.stringify(body);
  const workspace = answerWorkspaces.get(response);
  if (workspace === undefined || text === undefined) return text;
  const roots = workspaceRoots(workspace).filter((root) => text.includes(JSON.stringify(root).slice(1, -1)));
  if (roots.length === 0) return text;
  const fromHere = (words: string): string => roots.reduce((left, root) => namedFrom(root, left), words);
  return JSON.stringify(body, (key: string, value: unknown) => {
    if (key === "errors" && Array.isArray(value)) return value.map((entry) => told(entry, "message", fromHere));
    if (key === "artifact" && typeof value !== "string") return told(value, "path", fromHere);
    if (status >= 400) return typeof value === "string" && (key === "error" || key === "reason") ? fromHere(value) : value;
    if (!FILE_FIELD.test(key)) return value;
    return Array.isArray(value) ? value.map((item) => shownName(roots, key, item)) : shownName(roots, key, value);
  });
}
