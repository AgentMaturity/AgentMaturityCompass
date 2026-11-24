import { paramsFor } from "../cli-agent-options.js";
import { createNativeMcpSampling } from "../mcp/nativeMcpSampling.js";
import { nativeMcpSamplingAllowed, type LoadedNativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { interactiveOperator } from "../vault/operatorContext.js";

export function nativeMcpSamplingRun(interactiveApprovals: boolean) {
  const person = interactiveApprovals ? process.connected === true : process.stderr.isTTY === true && interactiveOperator({ workspace: process.cwd() }).ok;
  const controller = createNativeMcpSampling(person);
  return { controller, params: paramsFor,
    forServer: (config: LoadedNativeMcpConfiguration, workspace: string) =>
      controller.forServer(config.config.server.id, () => nativeMcpSamplingAllowed(config, workspace)) };
}
