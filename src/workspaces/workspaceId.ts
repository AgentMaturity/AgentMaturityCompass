const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export const DEFAULT_WORKSPACE_ID = "default";

/** The caller named a workspace with an id that no workspace can have. The message is for that person. */
export class InvalidWorkspaceIdError extends Error {
  constructor() { super("That is not a workspace id. It has 2 to 63 small letters, digits and hyphens, and starts with a letter or a digit."); }
}

export function normalizeWorkspaceId(input: string): string {
  const normalized = input.trim().toLowerCase();
  if (!WORKSPACE_ID_RE.test(normalized)) {
    throw new InvalidWorkspaceIdError();
  }
  return normalized;
}

export function isWorkspaceId(input: string): boolean {
  return WORKSPACE_ID_RE.test(input);
}

/** What a person reads when the folder's signed key list names another place than its path does, with the way back. */
export function movedFolderSentence(movedFrom: string, here: string): string {
  const back = movedFrom === DEFAULT_WORKSPACE_ID ? "at a path with no folder named workspaces in it" : `at a path that ends in workspaces/${movedFrom}`;
  return `This folder was moved or renamed. Its keys and its signed settings belong to the workspace name ${movedFrom}, and this path gives it the name ${here}, `
    + `so AMC cannot use the keys here or check who signed the settings. That alone does not mean that a record was changed. Put it back ${back}, then run the command again there.`;
}

export function workspaceIdFromDirectory(path: string, fallback = DEFAULT_WORKSPACE_ID): string {
  const normalized = path.replace(/\\/g, "/");
  const parts = normalized.split("/").filter((part) => part.length > 0);
  const workspacesIndex = parts.lastIndexOf("workspaces");
  if (workspacesIndex >= 0 && workspacesIndex + 1 < parts.length) {
    const candidate = parts[workspacesIndex + 1];
    if (candidate && isWorkspaceId(candidate)) {
      return candidate;
    }
  }
  // In single-workspace mode we intentionally use the configured fallback id
  // instead of deriving from arbitrary directory names.
  return fallback;
}
