import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import chalk from "chalk";
import { LIVE_FRAME_ENV } from "../llm/adapter/liveTextPreview.js";
import { MCP_NEEDS_ENV } from "../mcp/mcpNeeds.js";
import { TRUST_WORKSPACE_ENV } from "../security/workspaceTrust.js";
import { NO_PROXY_WARNING, withFirmProxy } from "../studio/firmProxy.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import type { chatAboutYouEnv } from "../you/aboutYouChat.js";
import { CHAT_NEXT_RUN_ENV } from "./nativeChatNextRun.js";

export interface ChatProgramDisplay {
  readonly interactiveApprovals?: boolean;
  readonly askUser?: boolean;
  readonly stream?: boolean;
  /** Written to the program and then closed. Without it the program gets no words at all. */
  readonly stdin?: string;
}
export interface ChatProgramPlace { readonly workspace: string; readonly entry: string; readonly agentId: string | null; readonly passphrase: string | null;
  /** What a question needs of the tool programs: which ones stay out, and which must start. */
  readonly needs: string | null;
  /** What the program has to know of what its AI is told about the person (./nativeChatDefaults.ts). */
  readonly about: ReturnType<typeof chatAboutYouEnv> }

/**
 * One command of AMC that the terminal chat runs: the same installed or source CLI, environment and folder as the chat.
 * `key` says when a waiting program fits. No shell, no other runner, no way around an approval, and no writer in the background.
 */
export function chatProgram(args: readonly string[], { interactiveApprovals, askUser, stream, stdin }: ChatProgramDisplay, { workspace, entry, agentId, passphrase, needs, about }: ChatProgramPlace):
{ /** Two programs with one key do the same. */ readonly key: readonly string[]; readonly start: (early?: boolean) => ChildProcess } {
  const steer = stream === true && interactiveOperator({ workspace }).ok, ipc = interactiveApprovals === true || askUser === true || steer;
  const outside = withFirmProxy(workspace, runtimeChildEnv(process.env, true));
  const command = [...(outside.NODE_USE_ENV_PROXY === "1" ? [NO_PROXY_WARNING] : []), ...process.execArgv, resolve(entry), ...(agentId === null ? [] : ["--agent", agentId]),
    ...(steer ? [...args.slice(0, 2), "--interactive-steer", ...args.slice(2)] : args)];
  // A program that waits for the next question took the proxy when it started, so the proxy counts among what has to be the same.
  const key = [...command, JSON.stringify(about), JSON.stringify([outside.HTTPS_PROXY, outside.HTTP_PROXY, outside.NO_PROXY, outside.NODE_EXTRA_CA_CERTS]), ...(needs === null ? [] : [needs])];
  return { key, start: (early = false) => {
    // The piped child follows this terminal's colour decision (chalk honours NO_COLOR, --no-color, TERM=dumb).
    const env: NodeJS.ProcessEnv = { ...outside, ...(passphrase === null ? {} : { AMC_VAULT_PASSPHRASE: passphrase }),
      ...(chalk.level > 0 ? { FORCE_COLOR: String(chalk.level) } : {}), ...(stream === true ? { [LIVE_FRAME_ENV]: "1" } : {}), ...(early ? { [CHAT_NEXT_RUN_ENV]: "1" } : {}), ...about };
    delete env[MCP_NEEDS_ENV];
    if (needs !== null) env[MCP_NEEDS_ENV] = needs;
    // Consent is recorded at chat admission. Later turns must never approve a changed workspace themselves.
    if (args[0] === "agent-loop" && args[1] === "run") delete env[TRUST_WORKSPACE_ENV];
    return spawn(process.execPath, command, { cwd: workspace, env, shell: false,
      stdio: [early || stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe", ...(ipc ? ["ipc" as const] : [])] });
  } };
}
