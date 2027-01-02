import { join } from "node:path";
import { Command } from "commander";
import { expect, vi } from "vitest";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import { registerLateStageCliCommands } from "../../src/cli-late-stage-commands.js";
import { registerSessionCommands } from "../../src/cli-session-commands.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import type { SessionEventStore } from "../../src/persistence/sessionEventStore.js";
import { buildSessionOpenMeta } from "../../src/session/sessionOpenMeta.js";
import { SessionService } from "../../src/session/sessionService.js";
import { SESSION_GENESIS } from "../../src/session/sessionTypes.js";
import { sha256Hex } from "../../src/utils/hash.js";

export const orphan = "fault-injected-session";
export const stages = ["record-only", "rows-only", "missing-opening", "close-without-seal"] as const;
export type Stage = typeof stages[number];
export type Backend = "sqlite" | "jsonl";

const injected = new Error("simulated interruption at the write boundary");

export function openInput() {
  return { sessionId: orphan, agentId: "default", harnessVersion: "fault-injection",
    compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
}

export function nativeEnvelope(seq: number, previous: string, turn: number | null) {
  return { v: 1, sessionId: orphan, seq, prevSessionEventHash: previous, turn, step: null, surface: { op: "none" }, synthetic: false };
}

/** As earlier versions of AMC closed a session: its last entry and its seal in two commits, so that one can stand without the other. */
export function inTwoCommits(store: SessionEventStore): void {
  Object.defineProperty(store, "together", { value: undefined });
}

/** Use real store writes and interrupt one lifecycle operation. No evidence files or database rows are edited. */
export function inject(backend: Backend, stage: Stage): void {
  const store = openSessionEventStore(process.cwd(), backend);
  const service = new SessionService(process.cwd(), store);
  try {
    if (stage === "rows-only") {
      // The historical diagnostics path wrote an ordinary signed audit without starting its session.
      store.appendSessionEvent({ sessionId: orphan, runtime: "unknown", eventType: "audit", meta: {} });
      return;
    }
    if (stage === "missing-opening") {
      // Exercise the lower-level writer's unfenced path: a signed native row begins at sequence 0 without the opening.
      store.startSession({ sessionId: orphan, runtime: "amc", binaryPath: "default", binarySha256: openInput().compositionDigest });
      store.appendSessionEvent({ sessionId: orphan, runtime: "amc", eventType: "turn/start", meta: {
        turn: 1, trigger: "user", amcSession: nativeEnvelope(0, SESSION_GENESIS, 1)
      } });
      return;
    }
    if (stage === "record-only") {
      // Age the start record wherever the service writes it; a generic SQLite start past the mark uses a fenced store.
      vi.spyOn(store, "appendSessionEvent").mockImplementationOnce(() => { throw injected; });
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 61_000);
      try { expect(() => service.open(openInput())).toThrow(injected); }
      finally { clock.mockRestore(); }
      return;
    }
    service.open(openInput());
    inTwoCommits(store);
    vi.spyOn(store, "sealSession").mockImplementationOnce(() => { throw injected; });
    expect(() => service.close({ reason: "completed" })).toThrow(injected);
  } finally { service.disposeWithoutClosing(); }
}

/**
 * HP-56 review F2: quarantine and unquarantine take the vault passphrase typed at their own prompt, never from the
 * environment. A test file answers that prompt by mocking vaultCli's promptPassphrase with `typedPassphrase.value`;
 * `cli` moves AMC_VAULT_PASSPHRASE there for those calls and puts it back.
 */
export const typedPassphrase = { value: "" };
const TYPED_COMMAND = new Set(["--quarantine", "--unquarantine"]);

export async function cli(...args: string[]) {
  const typed = args.some(arg => TYPED_COMMAND.has(arg)) && (process.env.AMC_VAULT_PASSPHRASE ?? "").length > 0 ? process.env.AMC_VAULT_PASSPHRASE! : null;
  if (typed !== null) { typedPassphrase.value = typed; vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined); }
  try { return await cliOnce(...args); } finally { if (typed !== null) vi.stubEnv("AMC_VAULT_PASSPHRASE", typed); }
}

async function cliOnce(...args: string[]) {
  const out: string[] = [], err: string[] = [];
  const originalExit = process.exitCode;
  let status = 0;
  process.exitCode = 0;
  const log = (line: unknown) => { out.push(String(line)); };
  const error = (line: unknown) => { err.push(String(line)); };
  const logSpy = vi.spyOn(console, "log").mockImplementation(log);
  const errorSpy = vi.spyOn(console, "error").mockImplementation(error);
  const program = new Command().exitOverride().configureOutput({ writeOut: log, writeErr: error });
  const group = (name: string) => program.command(name);
  try {
    registerSessionCommands(program);
    registerAgentCommands(program, { log, error, fail: () => { status = 1; }, exit: code => { status = code; } });
    if (args[0] === "sessions") {
      registerLateStageCliCommands({ program, activeAgent: () => undefined, demo: group("demo"), dashboard: group("dashboard"),
        watch: group("watch"), monitor: group("monitor"), integrations: group("integrations"), openExternalUrl: () => false });
    }
    await program.parseAsync(args, { from: "user" });
    return { status: status || Number(process.exitCode), out: out.join("\n"), err: err.join("\n") };
  } catch (cause) {
    return { status: 1, out: out.join("\n"), err: [...err, String(cause)].join("\n") };
  } finally { logSpy.mockRestore(); errorSpy.mockRestore(); process.exitCode = originalExit; }
}

export function run(prompt: string, ...flags: string[]) {
  return cli("agent-loop", "run", prompt, "--provider", "stub", "--tools", "none", "--credentials-home", join(process.cwd(), "credentials"), "--json", ...flags);
}

export function stored(backend: Backend, id: string) {
  const store = openSessionEventStore(process.cwd(), backend, { readOnly: true });
  try { return { rows: store.readSessionEvents(id), lifecycle: store.readSessionRecord(id) }; }
  finally { store.close(); }
}

type CliResult = Awaited<ReturnType<typeof cli>>;
export const output = (result: CliResult) => `${result.out}\n${result.err}`;
export const orphanNotice = /1 session[^\n]*failed[^\n]*checks/i;
export const orphanListCommand = /amc session verify --orphans/;
