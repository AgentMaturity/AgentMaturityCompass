import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { changeProjectTraceGrant } from "../watch/projectTraceGrants.js";
import { hostWorkspaceDir } from "../workspaces/workspacePaths.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import {
  currentHostedTraceMember,
  hostedTraceAuthority,
} from "./hostedTraceRead.js";

export function registerHostedTraceReads(trace: Command) {
  const group = trace
    .command("hosted-read")
    .description("Share scoped trace reads with an enrolled host identity");
  for (const action of ["issue", "revoke"] as const) {
    const cmd = group
      .command(action)
      .requiredOption("--host-dir <path>")
      .requiredOption("--user <id>")
      .requiredOption("--agent <id>")
      .requiredOption("--project <id>")
      .requiredOption("--session-token-file <path>");
    if (action === "issue") cmd.requiredOption("--expires-ms <utc-ms>");
    cmd.action(async (opts) => {
      const workspace = realpathSync(process.cwd()),
        workspaceId = workspaceIdFromDirectory(workspace);
      const hostDir = realpathSync(resolve(opts.hostDir));
      if (realpathSync(hostWorkspaceDir(hostDir, workspaceId)) !== workspace)
        throw Error("Run this command inside the chosen host workspace.");
      const owner = () => {
        const principal = localObservabilityPrincipal(
          workspace,
          opts.sessionTokenFile
        );
        if (!verifyTrustConfigSignature(workspace).valid)
          throw Error(
            "Restore the signed workspace trust policy before changing access."
          );
        if (!principal.roles.includes("OWNER"))
          throw Error("A current local workspace owner is required.");
        return principal.userId;
      };
      const authority = hostedTraceAuthority(hostDir);
      const result = await changeProjectTraceGrant(
        workspace,
        {
          action,
          hostAuthority: authority,
          subjectUserId: opts.user,
          projectId: opts.project,
          agentId: opts.agent,
          ...(action === "issue" ? { expiresMs: Number(opts.expiresMs) } : {}),
        },
        owner,
        (id) =>
          currentHostedTraceMember(hostDir, workspaceId, id)
            ? hostedTraceAuthority(hostDir)
            : null
      );
      console.log(JSON.stringify(result, null, 2));
    });
  }
}
