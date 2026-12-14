import type { Command } from "commander";
import { getMode } from "./mode/mode.js";
import { agentMarker } from "./vault/operatorContext.js";
import { containedExists } from "./utils/containedFs.js";
import { rotateAdminToken } from "./studio/adminToken.js";

export function registerBootstrapCommands(studio: Command) {
  studio.command("rotate-admin-token")
    .description("Replace the local Studio bootstrap token for one hour")
    .action(() => {
      const workspace = process.cwd();
      if (getMode(workspace) !== "owner" || agentMarker() !== null)
        throw new Error("Only a workspace operator can rotate this credential.");
      if (!containedExists(workspace, ".amc/amc.config.yaml")) throw new Error("Run this inside an initialized workspace.");
      const { expiresTs } = rotateAdminToken(workspace);
      console.log(`Replaced the local bootstrap token. It expires at ${new Date(expiresTs).toISOString()}. Sign in as a named user to approve actions.`);
    });
}
