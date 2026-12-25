import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { ownProcessGroup, terminateTree, waitForTreeExit } from "../../exec/processTree.js";
import { withVerifiedMcpExecutable } from "../../mcp/mcpExecutablePin.js";
import { sha256Hex } from "../../utils/hash.js";
import type { PreparedRequest } from "../../session/sessionService.js";
import { helperEnv, macInstallation } from "./helperMac.js";
import { enabledHelper, helperWords, limits, programChanged, ProgramError, type ProgramPin } from "./helpers.js";

export interface ProgramAccess {
  readonly workspace: string;
  readonly pin: ProgramPin;
  readonly check: () => void;
  readonly signal: AbortSignal;
  readonly deadline?: { wall: number; monotonic: number };
}
export class ProgramFailure extends Error {
  constructor(readonly reason: "PROTOCOL" | "TIMEOUT" | "OUTPUT_LIMIT" | "STOPPED" | "RECORD_FAILED") {
    super(reason);
  }
}
interface Question {
  prepared: PreparedRequest;
  sent: () => void;
}
type Command = "status" | "login" | "version" | Question;

// Only these literal arguments are executable. In particular, "login" is a subcommand,
// not /usr/bin/login. Pin the native entry point separately from the fixed argv.
async function run(access: ProgramAccess, command: Command): Promise<{ code: number | null; text: string; retained: boolean }> {
  const row = enabledHelper("codex");
  const question = typeof command === "object" ? command : null;
  const args =
    command === "status" ? row.statusArgv : command === "login" ? row.loginArgv : command === "version" ? ["--version"] : row.argv;
  const timeout = question ? limits.questionMs : command === "login" ? 120000 : 12000;
  const cap = question ? limits.wire : 8192;
  const { signal, pin } = access;
  const start = Date.now(),
    monotonic = performance.now();
  const expired = () =>
    Date.now() - start >= timeout ||
    performance.now() - monotonic >= timeout ||
    (!!access.deadline && (Date.now() >= access.deadline.wall || performance.now() >= access.deadline.monotonic));
  const check = () => {
    if (signal.aborted) throw new ProgramFailure("STOPPED");
    if (expired()) throw new ProgramFailure("TIMEOUT");
    enabledHelper("codex");
    access.check();
  };
  check();
  const mac = macInstallation();
  if (!mac || mac.path !== pin.executable.path) return programChanged();
  const root = realpathSync(tmpdir());
  for (const dir of [realpathSync(access.workspace), mac.home, process.env.AMC_HOME]) {
    if (dir && (root === dir || root.startsWith(dir + sep))) throw new ProgramFailure("STOPPED");
  }
  const cwd = mkdtempSync(join(root, "amc-helper-"));
  const launch = { command: mac.path, args: [], cwd, env: helperEnv(mac.home) };
  let retained = false;
  let code: number | null = null;
  const chunks: Buffer[] = [];
  try {
    const child = withVerifiedMcpExecutable(
      launch,
      pin,
      (checked) => {
        check();
        if (!mac.current()) programChanged();
        return spawn(checked.command, args, {
          cwd,
          env: launch.env,
          shell: false,
          detached: true,
          stdio: ["pipe", "pipe", command === "status" ? "pipe" : "ignore"],
        });
      },
      programChanged
    );
    const group = ownProcessGroup(child);
    let size = 0,
      frame = 0;
    let failure: unknown;
    let release: (() => void) | undefined;
    let stopped: (() => void) | undefined;
    const stop = (error: unknown) => {
      failure ??= error;
      if (!release) {
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        release = terminateTree(child, 2000, group);
        // Bound the wait even if the process never closes its handles.
        stopped?.();
      }
    };
    const abort = () => stop(new ProgramFailure("STOPPED"));
    const poll = () => {
      try {
        check();
      } catch (error) {
        stop(error);
      }
    };
    const timer = setInterval(poll, 1000);
    const deadline = setTimeout(() => stop(new ProgramFailure("TIMEOUT")), timeout);
    signal.addEventListener("abort", abort, { once: true });
    try {
      await new Promise<void>((resolve) => {
        stopped = resolve;
        const broken = () => stop(new ProgramFailure("PROTOCOL"));
        child.once("error", () => {
          broken();
          resolve();
        });
        child.once("close", (value) => {
          code = value;
          resolve();
        });
        child.stdin?.on("error", broken);
        const receive = (chunk: Buffer) => {
          if (failure) return;
          if (expired()) return stop(new ProgramFailure("TIMEOUT"));
          if ((size += chunk.length) > cap) return stop(new ProgramFailure("OUTPUT_LIMIT"));
          if (question)
            for (const byte of chunk) {
              if (byte === 10) frame = 0;
              else if (++frame > limits.frame) return stop(new ProgramFailure("OUTPUT_LIMIT"));
            }
          chunks.push(chunk);
        };
        child.stdout?.on("data", receive).on("error", broken);
        child.stderr?.on("data", receive).on("error", broken);
        try {
          if (question) {
            if (macInstallation()?.path !== mac.path) programChanged();
            withVerifiedMcpExecutable(
              launch,
              pin,
              () => {
                check();
                if (!mac.current()) programChanged();
                const body = question.prepared.toBytes();
                if (sha256Hex(body) !== question.prepared.requestDigest || !child.stdin) throw new ProgramFailure("RECORD_FAILED");
                child.stdin.end(body);
                question.sent();
              },
              programChanged
            );
          } else child.stdin?.end();
        } catch (error) {
          stop(error);
        }
      });
      if (!failure) check();
    } finally {
      clearInterval(timer);
      clearTimeout(deadline);
      signal.removeEventListener("abort", abort);
      if (!release && group.observe() !== false) release = terminateTree(child, 2000, group);
      if (release) {
        const gone = await waitForTreeExit(child, 2500, group);
        release();
        if (!gone) failure = new ProgramError(503, "HELPER_UNAVAILABLE",
          "AMC could not confirm that Codex stopped. Check running programs and usage before trying again.");
      }
    }
    if (failure) throw failure;
  } finally {
    try {
      rmdirSync(cwd);
    } catch {
      retained = true;
    }
  }
  return { code, text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)).trim(), retained };
}

interface SignIn {
  signIn: "in" | "out" | "unknown";
  payment: "plan" | "key" | "unknown";
  next: "ready" | "open-program";
}
export async function checkSignIn(access: ProgramAccess, login = false): Promise<SignIn> {
  if (login) await run(access, "login");
  const { code, text } = await run(access, "status");
  if (code === 0 && text === "Logged in using ChatGPT") return { signIn: "in", payment: "plan", next: "ready" };
  if (code === 0 && /^Logged in using an API key(?: - [A-Za-z0-9_-]{1,16}\.\.\.[A-Za-z0-9_-]{1,16})?$/.test(text))
    return { signIn: "in", payment: "key", next: "ready" };
  return {
    signIn: (code === 1 || code === 0) && text === "Not logged in" ? "out" : "unknown",
    payment: "unknown",
    next: "open-program",
  };
}

export async function signedInVersion(access: ProgramAccess): Promise<string> {
  if ((await checkSignIn(access)).signIn !== "in") throw new ProgramError(409, "SIGN_IN_REQUIRED", helperWords.signIn);
  const { code, text } = await run(access, "version");
  const version = /^codex-cli (\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(text)?.[1];
  if (code !== 0 || !version || version.length > 80) return programChanged();
  return version;
}

export async function answer(access: ProgramAccess, question: Question): Promise<{ text: string; retained: boolean }> {
  const result = await run(access, question);
  if (result.code !== 0) throw new ProgramFailure("PROTOCOL");
  return result;
}
