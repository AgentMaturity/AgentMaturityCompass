import { basename } from "node:path";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { isDirectPerson } from "../studio/directPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";

export function savedServers(workspace: string) {
  const { entries, problems } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
  return {
    servers: entries.map(({id,scope,transport,reviewed,signatureValid,reviewBindingValid,rollbackStatus,config}) => {
      const changed = signatureValid === false || reviewBindingValid === false || rollbackStatus === "refused";
      const state = changed ? "changed" : reviewed && rollbackStatus !== "not-checkable" ? "reviewed" : "unreviewed";
      return { id, scope, transport, reviewed, signatureValid, tools: config.grants?.map(grant => /^[a-zA-Z0-9_.-]{1,128}$/.test(grant.name) ? grant.name : "Unrecognized tool name") ?? [], state };
    }),
    problems: problems.map(({scope,path}) => {
      const id = basename(path, ".json");
      return { scope, id: path.endsWith(".json") && /^[a-zA-Z0-9_-]{1,32}$/.test(id) ? id : null, reasonCode: "CONFIG_UNREADABLE" };
    })
  };
}

export const handleMcpServersRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname === "/api/v1/mcp/servers" && method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    const native = context.nativeTasks, actor = native?.admissionActor;
    if (!actor?.userId || actor.isAdmin || actor.thisComputer || native?.demo || !native?.executionAllowed() ||
      native.principalId !== "session:LOCAL_USER:" + actor.userId || !context.revalidateAuthority ||
      !isDirectPerson(req, {authSource:"LOCAL_USER",roles:Array.from(context.roles ?? [])}, "OWNER")) {
      apiError(res,403,"Sign in as the owner on this computer.");
    } else if (context.revalidateAuthority()) {
      const data = savedServers(context.workspace);
      if (context.revalidateAuthority()) apiSuccess(res, data);
    }
    return true;
  }
  return false;
};
