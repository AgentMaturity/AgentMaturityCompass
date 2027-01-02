import { controlPaths, type Control } from "./controlOpenapi.js";
import { flag, integer, object, text, type Paths } from "./protectedOpenapi.js";

const workspaceId = { ...text, pattern: "^[a-z0-9][a-z0-9-]{1,62}$" };
const username = { ...text, minLength: 1 };
const role = { ...text, enum: ["OWNER", "OPERATOR", "AUDITOR", "VIEWER"], default: "VIEWER" };
const membership = object({ username, workspaceId, role }, ["username", "workspaceId"]);
const rows = { type: "array", items: object({}) };

export function hostOperations(): Paths {
  const prefix = "/host/api/";
  const portfolio = (path: string, summary: string): Control => ({
    path: prefix + path, method: "GET", summary, access: "host",
    description: "Includes only workspaces visible to the current host user.",
    data: object({ workspaceCount: integer, rows }, ["workspaceCount", "rows"])
  });
  const admin = (path: string, summary: string, body: object, status = 200, description?: string): Control => ({
    method: "POST", path: prefix + path, access: "hostAdmin", summary, body, status, description
  });
  return controlPaths("Workspace host", [
    portfolio("portfolio/forecast", "Review forecasts across accessible workspaces"),
    portfolio("bench/portfolio", "Review benchmark summaries across accessible workspaces"),
    portfolio("audit/portfolio", "Review audit summaries across accessible workspaces"),
    { method: "GET", path: prefix + "workspaces", access: "host", summary: "List accessible workspaces",
      data: object({ workspaces: rows }, ["workspaces"]) },
    { method: "GET", path: prefix + "workspaces/{workspaceId}/open", access: "host", status: 302,
      parameters: { workspaceId }, summary: "Open the selected workspace in Studio",
      description: "Checks workspace access before issuing a workspace session and redirecting the browser.",
      responses: { "404": { description: "The workspace is unavailable." } } },
    { method: "GET", path: prefix + "users", access: "hostAdmin", summary: "List host users", data: object({ users: rows }) },
    admin("workspaces", "Create a workspace", object({ workspaceId, name: text }, ["workspaceId"]), 201,
      "The creator receives owner access in the new workspace."),
    { ...admin("workspaces/delete", "Archive a hosted workspace", object({ workspaceId }, ["workspaceId"])),
      description: "Stop the workspace and move its directory. Verify the returned path and the contents before relying on it for recovery. This is a move on the same host.",
      data: object({ ok: { const: true }, workspaceId, tombstone: text }, ["ok", "workspaceId", "tombstone"]),
      responses: { "409": { description: "A legal hold check or folder check failed, or a move was interrupted. Inspect host audit records and legal holds before retrying." } } },
    admin("users/add", "Create a host account", object({ username, password: { ...text, minLength: 8, format: "password", writeOnly: true },
      isHostAdmin: flag }, ["username", "password"]), 201),
    admin("users/disable", "Disable a host account", object({ username }, ["username"])),
    admin("memberships/grant", "Grant a role in one workspace", membership),
    admin("memberships/revoke", "Revoke a role in one workspace", membership)
  ]);
}
