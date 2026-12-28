import { basename } from "node:path";
import type { IncomingMessage } from "node:http";
import { mcpWaiting } from "../mcp/mcpForChat.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import { shownServerText } from "../mcp/mcpAddReview.js";
import { mcpKeysOf } from "../mcp/mcpRemove.js";
import { mcpTimingOf } from "../mcp/mcpTiming.js";
import { mayReadPages } from "../mcp/serverExtras.js";
import { mcpInUse, mcpKeptOff } from "../mcp/mcpUse.js";
import { mcpToolTokens } from "../mcp/mcpWords.js";
import { READY_SERVERS } from "../mcp/readyServers.js";
import { nativeMcpHttpEndpoint } from "../mcp/nativeMcpHttpTransport.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { isDirectPerson } from "../studio/directPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { nativeMcpSignIns, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import type { NativeTaskApiContext } from "./nativeTasksRouter.js";

/** An owner with an account whose request comes from this computer. A tool program uses keys and sign-ins of that person. */
export function isOwnerHere(req: IncomingMessage, native: NativeTaskApiContext | undefined, roles: ReadonlySet<string> | undefined): boolean {
  const actor = native?.admissionActor;
  return !!actor?.userId && !actor.isAdmin && !actor.thisComputer && !native!.demo && native!.executionAllowed()
    && native!.principalId === "session:LOCAL_USER:" + actor.userId
    && isDirectPerson(req, { authSource: "LOCAL_USER", roles: Array.from(roles ?? []) }, "OWNER");
}

/** What AMC starts or calls, on one line. An address without what stands behind a question mark, because that can be a key. */
function runsOf(server: NativeMcpConfiguration["server"]): string {
  if (server.transport !== "streamable-http") return shownServerText([server.command, ...(server.args ?? [])].join(" "), 4_096);
  const { origin, pathname } = new URL(server.url);
  return origin + pathname;
}

/** Is the owner signed in to the service? Undefined for a program without a sign-in, and when the key store cannot be read. Nobody is called. */
async function signedIn(workspace: string, { server }: NativeMcpConfiguration): Promise<{ signedIn?: boolean }> {
  if (server.transport !== "streamable-http" || server.auth === undefined) return {};
  try { return { signedIn: (await nativeMcpSignIns({ workspace }).resourcesFor(nativeMcpHttpEndpoint(server.url, server.origin))).length > 0 }; } catch { return {}; }
}

const tokens = (about: number | undefined) => about === undefined ? {} : { tokens: about };
async function savedServers(workspace: string) {
  const { entries, problems } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace)), use = mcpInUse(workspace), trusted = admitFolderContent(workspace).loaded;
  const { look, folder } = mcpWaiting(workspace, entries);
  return {
    ready: READY_SERVERS, waiting: { look: look.length, folder },
    servers: await Promise.all(entries.map(async ({id,scope,transport,reviewed,signatureValid,rollbackStatus,here,config,path,sha256}) => {
      const state = here === "changed" ? "changed" : reviewed && scope === "project" && !trusted ? "not-trusted" : reviewed && here === "not-yet" ? "not-here" : reviewed && rollbackStatus !== "not-checkable" ? "reviewed" : "unreviewed";
      const tools = config.grants?.filter(({ name }) => !name.startsWith("resources/")).map(({ name, actionClass }) => ({ name: /^[a-zA-Z0-9_./-]{1,128}$/.test(name) ? name : "Unrecognized tool name", kind: actionClass })) ?? [];
      // "unknown": AMC cannot read the list, so it says of no server whether it is on.
      const kept = mcpKeptOff(`${scope}:${id}`)?.code;
      return { id, scope, transport, reviewed, signatureValid, tools: tools.map(({ name }) => name), kinds: tools.map(({ kind }) => kind), ...(mayReadPages(config) ? { pages: true } : {}), state,
        sha256, path, runs: runsOf(config.server), keys: mcpKeysOf({ config }),
        timing: mcpTimingOf(config), ...tokens(here === "allowed" ? mcpToolTokens({ path, config }) : undefined),
        use: use === "damaged" || kept === "mcp-use-unreadable" ? "unknown" : kept === "mcp-off-everywhere" ? "nowhere" : use[`${scope}:${id}`] ?? "off", ...await signedIn(workspace, config) };
    })),
    problems: problems.map(({scope,path}) => {
      const id = basename(path, ".json");
      return { scope, id: path.endsWith(".json") && /^[a-zA-Z0-9_-]{1,32}$/.test(id) ? id : null, reasonCode: "CONFIG_UNREADABLE" };
    })
  };
}

export const handleMcpServersRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname === "/api/v1/mcp/servers" && method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    if (!context.revalidateAuthority || !isOwnerHere(req, context.nativeTasks, context.roles)) {
      apiError(res,403,"Sign in as the owner on this computer.");
    } else if (context.revalidateAuthority()) {
      const data = await savedServers(context.workspace);
      if (context.revalidateAuthority()) apiSuccess(res, data);
    }
    return true;
  }
  return false;
};
