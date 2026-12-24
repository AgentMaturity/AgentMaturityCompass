import { handleMcpServerAddRoute } from "../../src/api/mcpServerAddRouter.js";
import { handleMcpServersRoute } from "../../src/api/mcpServersRouter.js";
import { handleMcpServerStepsRoute, type McpStepContext } from "../../src/api/mcpServerStepsRouter.js";
import type { ApiRouteContext } from "../../src/api/index.js";
import { StepRefusal, type LocalOwner } from "../../src/studio/localOwner.js";
import { callRoute } from "./routeCall.js";

export const PAGE_PASSWORD = "the-owners-own-password";
export const pageOwner: LocalOwner = { userId: "u-asha", username: "asha", confirm: async (password, { nothing }) => {
  if (password !== PAGE_PASSWORD) throw new StepRefusal(403, "PASSWORD_WRONG", `That is not your password. ${nothing}`);
} };

/** The tool programs of the page, asked by an owner at this computer, as Studio hands a request over. `said` keeps every answer. */
export function mcpPage(workspace: string, more: { readonly from?: string; readonly demo?: boolean } = {}) {
  const said: string[] = [];
  const context = { workspace, roles: new Set(["OWNER"]), revalidateAuthority: () => true, nativeTasks: { owner: pageOwner, demo: more.demo === true, executionAllowed: () => true,
    principalId: `session:LOCAL_USER:${pageOwner.userId}`, admissionActor: { userId: pageOwner.userId, isAdmin: false } } } as unknown as McpStepContext & ApiRouteContext;
  const send = async (method: string, path: string, body?: unknown) => {
    const answer = await callRoute(async (pathname, verb, req, res) => {
      Object.assign(req, { headers: { host: "127.0.0.1:4173", origin: "http://127.0.0.1:4173" }, socket: { remoteAddress: more.from ?? "127.0.0.1", localAddress: "127.0.0.1", localPort: 4173 } });
      return await handleMcpServersRoute(pathname, verb, req, res, context) || await handleMcpServerAddRoute(pathname, verb, req, res, context) || handleMcpServerStepsRoute(pathname, verb, req, res, context);
    }, workspace, method, `/api/v1/mcp/servers${path}`, body);
    said.push(answer.body);
    return { status: answer.status, data: answer.json?.data, error: answer.json?.error, code: (answer.json as { code?: string } | undefined)?.code };
  };
  return { said, get: (path: string) => send("GET", path), post: (step: string, body: object) => send("POST", `/${step}`, body), list: async () => (await send("GET", "")).data.servers as any[] };
}
