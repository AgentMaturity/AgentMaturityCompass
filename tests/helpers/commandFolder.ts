/** A folder of a person where commands are on: its signed list holds `bash` with these limits. And its signed rows. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { openLedger } from "../../src/ledger/ledger.js";
import type { SandboxBackend, SandboxOutcome, SandboxPolicy } from "../../src/sandbox/sandboxTypes.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig, type ToolDefinition } from "../../src/toolhub/toolsSchema.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";
import { trustFolderForTest } from "./trustFolder.js";

export interface CommandFolder { readonly project: string; readonly home: string }

/** `asPerson` puts a terminal on the input, as a person has it. */
export function commandFolder({ asPerson = true } = {}): () => CommandFolder {
  let at: CommandFolder;
  const input = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  beforeEach(() => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
    clearAgentMarkersForTest();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-own-command-")));
    at = { project: join(root, "project"), home: join(root, "home") };
    vi.stubEnv("AMC_HOME", at.home); vi.stubEnv("HOME", at.home);
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    mkdirSync(join(at.project, "out"));
    trustFolderForTest(at.project);
    if (asPerson) Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
  });
  afterEach(() => {
    if (input) Object.defineProperty(process.stdin, "isTTY", input); else Reflect.deleteProperty(process.stdin, "isTTY");
    vi.unstubAllEnvs();
    rmSync(join(at.project, ".."), { recursive: true, force: true });
  });
  return () => at;
}

/** Signs the list. `null` leaves commands out. */
export function signCommands({ project }: CommandFolder, changes: Partial<ToolDefinition> | null = {}): void {
  const config = defaultToolsConfig(), { allowedTools } = config.tools, shell = allowedTools.find(tool => tool.name === "bash")!;
  if (changes === null) config.tools.allowedTools = allowedTools.filter(tool => tool !== shell);
  else Object.assign(shell, { nativeSandbox: { kind: "os-native", writableDirectories: ["out"] } }, changes);
  if (changes?.allow?.commands) config.tools.version = 2;
  initToolsConfig(project, config);
  trustFolderForTest(project);
}

/** The payloads of the signed rows with this name. */
export function rowsNamed({ project }: CommandFolder, name: string): Record<string, unknown>[] {
  const ledger = openLedger(project);
  try { return ledger.getAllEvents().filter(event => event.event_type === "audit" && event.payload_inline !== null).map(event => JSON.parse(event.payload_inline!) as Record<string, unknown>).filter(row => row.auditType === name); }
  finally { ledger.close(); }
}

/** A fence that runs nothing. It notes what it was asked and answers as told. */
export function madeUpFence(answer: Partial<SandboxOutcome> = {}): SandboxBackend & { readonly asked: { readonly command: readonly string[]; readonly policy: SandboxPolicy }[] } {
  const asked: { command: readonly string[]; policy: SandboxPolicy }[] = [];
  return { kind: "seatbelt", asked, available: () => ({ ok: true }), run: async (command, _cwd, policy) => {
    asked.push({ command, policy });
    return { confined: true, backend: "seatbelt", failure: null, exitCode: 0, timedOut: false, stdout: "", stderr: "", writableRoots: policy.writableRoots, treeExitProven: true, ...answer };
  } };
}
