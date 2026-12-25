import { spawnSync } from "node:child_process";
import { NON_INTERACTIVE_ENV, STARTED_BY_AI, commandEnv } from "../../utils/providerKeys.js";

/** The bash tool's default. ponytail: spawnSync kills only the direct child; a grandchild holding the pipe can outlast it (async runProcess with reapOnExit if that bites). */
export const TOOLHUB_SPAWN_TIMEOUT_MS = 120_000;

type SpawnResult = { code: number; stdout: string; stderr: string; signal: string | null; errorCode: string | null };

/** What a simulated call reports: the command it would have run. */
export function simulatedSpawn(command: string): SpawnResult {
  return { code: 0, stdout: `SIMULATE ${command}`.trim(), stderr: "", signal: null, errorCode: null };
}

/** spawnSync killed at `timeoutMs`, keeping its signal and spawn error code for the caller's outcome. */
export function boundedSpawn(binary: string, argv: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): SpawnResult {
  const out = spawnSync(binary, argv, { cwd, env, encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
  return {
    code: out.status ?? 1,
    stdout: out.stdout ?? "",
    stderr: out.stderr ?? "",
    signal: out.signal ?? null,
    errorCode: (out.error as NodeJS.ErrnoException | undefined)?.code ?? null
  };
}

export function executeProcessSpawn(params: {
  binary: string;
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  simulate: boolean;
  timeoutMs: number;
}): SpawnResult {
  if (params.simulate) return simulatedSpawn(`${params.binary} ${params.argv.join(" ")}`);
  // The shell's allow-list: a binary AMC allows is not handed AMC's secrets or tokens it has never heard of.
  // The AI that asks for the binary can add to its environment, but it cannot take its own mark away.
  const env = { ...commandEnv(process.env), ...NON_INTERACTIVE_ENV, ...(params.env ?? {}), [STARTED_BY_AI]: "1" };
  return boundedSpawn(params.binary, params.argv, params.cwd, env, params.timeoutMs);
}
