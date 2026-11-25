import { resolve } from "node:path";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { usesProcessGroups } from "../exec/processTree.js";
import { withVerifiedMcpExecutable } from "./mcpExecutablePin.js";
import type { NativeMcpStdioServer } from "./nativeMcpClient.js";
import { mcpReviewedLaunch } from "./nativeMcpReviewPin.js";
import type { NativeMcpSamplingHandler } from "./nativeMcpServerSampling.js";
import { NativeMcpStdioTransport } from "./nativeMcpStdioTransport.js";

export function nativeMcpLaunchInput(server: NativeMcpStdioServer, workspace: string) {
  if (!server.command || server.command.includes("\0")) throw new Error("MCP server requires an explicit executable");
  return { command: server.command, args: [...(server.args ?? [])], cwd: resolve(workspace),
    env: { ...getDefaultEnvironment(), ...server.env }, maxBufferSize: 4 * 1024 * 1024 };
}

export function createNativeMcpStdioTransport(server: NativeMcpStdioServer, workspace: string, onStderr: (chunk: Buffer) => void,
  sampling?: NativeMcpSamplingHandler) {
  const launch = nativeMcpLaunchInput(server, workspace);
  const { executablePin, onExecutableRefusal } = mcpReviewedLaunch(server, workspace);
  if (usesProcessGroups) return new NativeMcpStdioTransport({ ...launch, onStderr,
    ...(sampling ? { sampling } : {}), ...(executablePin ? { executablePin, onExecutableRefusal } : {}) });
  // Keep SDK cross-spawn behavior on Windows. Its start method calls spawn synchronously.
  const stdio = new StdioClientTransport({ ...launch, command: executablePin?.kind === "files" ? executablePin.executable.path : launch.command, stderr: "pipe" });
  if (executablePin) {
    const start = stdio.start.bind(stdio);
    stdio.start = () => withVerifiedMcpExecutable(launch, executablePin, start, onExecutableRefusal);
  }
  stdio.stderr?.on("data", onStderr);
  return stdio;
}
