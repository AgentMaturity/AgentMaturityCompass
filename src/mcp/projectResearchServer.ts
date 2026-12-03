import { realpathSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { verifyLocalObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { projectResearchToolInput, runProjectTraceResearch } from "../observability/projectTraceResearch.js";
import { readPrivateTokenFile } from "../setup/nativeApprovalIdentity.js";
import { hasProjectTraceGrant } from "../watch/projectTraceGrants.js";
import { unboundClaim, withClaim } from "./mcpClaimOutput.js";

type ReaderOptions = { workspace: string; agent: string; project: string; sessionTokenFile: string };
const unavailable = "Project research unavailable to this reader.";

export function createProjectResearchServer(options: ReaderOptions): McpServer {
  const workspace = realpathSync(options.workspace);
  const scope = { agentId: options.agent, projectId: options.project };
  const token = readPrivateTokenFile(options.sessionTokenFile, "Project reader session");
  function authorize(): void {
    const reader = verifyLocalObservabilityPrincipal(workspace, token);
    if (reader.roles.length !== 1 || reader.roles[0] !== "VIEWER"
        || !hasProjectTraceGrant(workspace, { ...scope, subjectUserId: reader.userId })) {
      throw new Error(unavailable);
    }
  }
  authorize();

  const server = new McpServer({ name: "amc-project-research", version: "1.0.0" });
  let reading = false;
  server.registerTool("amc_project_trace_research", {
    description: "Triage execution errors or check expected span kinds within this reader's configured project and agent.",
    inputSchema: projectResearchToolInput,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async (query, extra) => {
    if (reading) return { isError: true, content: [{ type: "text", text: "The reader is processing another request." }] };
    reading = true;
    try {
      authorize();
      const result = await runProjectTraceResearch(workspace, { ...query, ...scope }, {
        signal: extra.signal, boundLedgerVerification: true,
      });
      const response = withClaim(JSON.stringify(result), unboundClaim("mcp:amc_project_trace_research", "runtime_observation"), result);
      authorize();
      return response;
    } catch {
      return { isError: true, content: [{ type: "text", text: unavailable }] };
    } finally {
      reading = false;
    }
  });
  return server;
}

export async function startProjectResearchServer(options: ReaderOptions): Promise<void> {
  const server = createProjectResearchServer(options);
  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 32 * 1024 }));
}
