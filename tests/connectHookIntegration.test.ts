import { createServer, type RequestListener } from "node:http";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as orgSigner from "../src/org/orgSigner.js";
import { startBridgeServer } from "../src/bridge/bridgeServer.js";
import { observedAepActionEventSchema } from "../src/bridge/hookIngress.js";
import {
  CLAUDE_CODE_HOOK_SOURCE,
  GEMINI_CLI_HOOK_SOURCE,
  HookIntegrationError,
  amcCliScriptPath,
  getHookIntegrationStatus,
  installHookIntegration,
  mapProviderHookEvent,
  removeHookIntegration
} from "../src/adapters/hookIntegration.js";
import { forwardProviderHookEvent, hookWorkspace } from "../src/adapters/hookForwarder.js";
import { CLAUDE_CONTROL_STATUS_MESSAGE, CLAUDE_OBSERVE_SESSION_HOOKS, CLAUDE_STATUS_MESSAGE, claudeActionId } from "../src/adapters/hookProviders/claudeCode.js";
import { HOOK_CONTROL_INTEGRATION_ID, HOOK_INTEGRATION_ID } from "../src/adapters/hookProviders/installFiles.js";
import { boundClaudeCode } from "./helpers/claudeCodeHookFixtures.js";
import { getPublicKeyHistory } from "../src/crypto/keys.js";
import { openLedger } from "../src/ledger/ledger.js";
import { leasePayloadSchema } from "../src/leases/leaseSchema.js";
import { loadLeaseRevocations } from "../src/leases/leaseStore.js";
import { verifyLeaseToken } from "../src/leases/leaseVerifier.js";
import { verifyReceipt } from "../src/receipts/receipt.js";
import { initWorkspace } from "../src/workspace.js";
import * as logChain from "../src/transparency/logChain.js";
import { approvalPolicyPath, approvalPolicySigPath, initApprovalPolicy, verifyApprovalPolicySignature } from "../src/approvals/approvalPolicyEngine.js";
import { signFileWithAuditor } from "../src/org/orgSigner.js";
import { sha256Hex } from "../src/utils/hash.js";
import { canonicalize } from "../src/utils/json.js";
import { PI_HOOK_SOURCE } from "../src/adapters/hookProviders/pi.js";
import { getPurposeKeyHistory } from "../src/keys/signingKeys.js";
import { createAmcPiExtension } from "../src/adapters/pi/amcPiExtension.js";
import { inspectHookHealth } from "../src/watch/hookHealthDiagnostics.js";
import { stableNodePath } from "../src/adapters/hookProviders/nodePath.js";
import { fakePiPackage, removeFixtureWorkspaces } from "./helpers/piHookFixtures.js";

const roots: string[] = [];

function newWorkspace(prefix = "amc-connect-hooks-"): string {
  const workspace = mkdtempSync(join(tmpdir(), prefix));
  roots.push(workspace);
  // witnessing: false: this suite counts the ledger rows it writes from an empty ledger, without the creation marker.
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", witnessing: false });
  return workspace;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function hookPaths(workspace: string, provider: "claude-code" | "gemini-cli"): {
  config: string;
  ignore: string;
  token: string;
  manifest: string;
  signature: string;
} {
  const config = provider === "claude-code"
    ? join(workspace, ".claude", "settings.local.json")
    : join(workspace, ".gemini", "settings.json");
  const manifest = join(workspace, ".amc", "hooks", `${provider}.json`);
  return {
    config,
    ignore: join(workspace, ".gitignore"),
    token: join(workspace, ".amc", "hooks", `${provider}.lease`),
    manifest,
    signature: `${manifest}.sig`
  };
}

function decodeLease(token: string): ReturnType<typeof leasePayloadSchema.parse> {
  const payloadPart = token.split(".")[0];
  if (!payloadPart) throw new Error("missing lease payload");
  const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
  const padded = `${normalized}${"=".repeat((4 - normalized.length % 4) % 4)}`;
  return leasePayloadSchema.parse(JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as unknown);
}

async function listen(
  handler: RequestListener
): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolvePromise, rejectPromise) => {
      server.close((error) => error ? rejectPromise(error) : resolvePromise());
    })
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!address || typeof address === "string") throw new Error("server did not bind");
  return address.port;
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("AMC provider hook integration", () => {
  test("dry-run is pure and lists every exact file without minting a lease", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");

    const result = installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "research-agent",
      dryRun: true
    });

    expect(result.dryRun).toBe(true);
    expect(result.applied).toBe(false);
    expect(result.files.map((row) => row.path)).toEqual([
      paths.config,
      paths.ignore,
      paths.token,
      paths.manifest,
      paths.signature
    ]);
    expect(result.files.every((row) => row.action === "would-create")).toBe(true);
    expect(existsSync(paths.config)).toBe(false);
    expect(existsSync(paths.ignore)).toBe(false);
    expect(existsSync(paths.token)).toBe(false);
    expect(existsSync(paths.manifest)).toBe(false);
    expect(existsSync(paths.signature)).toBe(false);
  });

  test("installs Claude Code observation hooks without replacing unrelated settings", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    writeJson(paths.config, {
      env: { KEEP_ME: "yes" },
      hooks: {
        PostToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "npm test" }] }]
      }
    });

    const installed = installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "research-agent",
      bridgeBase: "http://127.0.0.1:4321",
      ttl: "7d"
    });

    expect(installed.applied).toBe(true);
    expect(installed.source).toEqual(CLAUDE_CODE_HOOK_SOURCE);
    const configText = readFileSync(paths.config, "utf8");
    const config = readJson(paths.config) as {
      env: Record<string, string>;
      hooks: Record<string, Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>>;
    };
    expect(config.env.KEEP_ME).toBe("yes");
    expect(config.hooks.PostToolUse).toHaveLength(2);
    expect(config.hooks.PostToolUseFailure).toHaveLength(1);
    expect(config.hooks.PreToolUse).toHaveLength(1);
    const handler = config.hooks.PreToolUse[0]!.hooks[0]!;
    // Observe names a Node that survives `brew upgrade` (nodePath.ts); control keeps process.execPath.
    expect(handler.command).toBe(stableNodePath());
    expect(isAbsolute(handler.command as string)).toBe(true);
    const handlerArgs = handler.args as string[];
    expect(isAbsolute(handlerArgs[0]!)).toBe(true);
    // P1-23: the hook runs AMC's forwarder entry (no CLI bootstrap) with the same flags `connect hooks forward` takes.
    expect(handlerArgs[0]).toMatch(/[\\/]dist[\\/]adapters[\\/]hookForwarder\.js$/);
    expect(handler.onFailure).toBeUndefined();
    expect(handler.args).toEqual(expect.arrayContaining([
      "--provider",
      "claude-code",
      "--agent",
      "research-agent"
    ]));
    expect(configText).not.toContain(readFileSync(paths.token, "utf8").trim());
    expect(readFileSync(paths.ignore, "utf8")).toContain(".amc/hooks/");
    expect(statSync(paths.token).mode & 0o077).toBe(0);
    expect(existsSync(paths.manifest)).toBe(true);
    expect(existsSync(paths.signature)).toBe(true);
    const manifest = readJson(paths.manifest) as {
      v: number;
      handlers: Array<{ eventName: string; phase: string; handlerSha256: string }>;
      observation: { eventTypes: string[] };
    };
    expect(manifest.v).toBe(2);
    // Observe mode watches the whole session: the tool hooks plus every session hook, in event-name order.
    expect(manifest.handlers.map((row) => [row.eventName, row.phase])).toEqual([
      ["PostToolUse", "completed"],
      ["PostToolUseFailure", "failed"],
      ["PreToolUse", "requested"],
      ...CLAUDE_OBSERVE_SESSION_HOOKS.map((eventName) => [eventName, "session-event"]),
    ].sort((left, right) => left[0]!.localeCompare(right[0]!)));
    expect(manifest.handlers.every((row) => /^[a-f0-9]{64}$/.test(row.handlerSha256))).toBe(true);
    expect(manifest.observation.eventTypes).toEqual([
      "action.requested",
      "action.completed",
      "action.failed",
    ]);

    const lease = readFileSync(paths.token, "utf8").trim();
    const verified = verifyLeaseToken({
      workspace,
      token: lease,
      expectedAgentId: "research-agent",
      requiredScope: "hook:observe",
      routePath: "/hooks/aep/0.1/events",
      revokedLeaseIds: new Set()
    });
    expect(verified.ok).toBe(true);
    expect(verified.payload?.scopes).toEqual(["hook:observe"]);
    expect(verified.payload?.routeAllowlist).toEqual(["/hooks"]);

    const status = getHookIntegrationStatus({ workspace, provider: "claude-code" });
    expect(status.state).toBe("installed");
    expect(status.configOwned).toBe(true);
    expect(status.leaseValid).toBe(true);
    expect(status.manifestValid).toBe(true);
    expect(status.issues).toEqual([]);
  });

  test("reinstall is byte-idempotent and does not rotate a valid lease", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    const options = {
      workspace,
      provider: "claude-code" as const,
      agentId: "idempotent-agent",
      bridgeBase: "http://localhost:3212"
    };
    installHookIntegration(options);
    const before = Object.fromEntries(
      Object.entries(paths).map(([key, path]) => [key, readFileSync(path)])
    );

    const second = installHookIntegration(options);

    expect(second.applied).toBe(false);
    expect(second.changed).toBe(false);
    for (const [key, path] of Object.entries(paths)) {
      expect(readFileSync(path)).toEqual(before[key]);
    }
    const config = readJson(paths.config) as {
      hooks: { PreToolUse: Array<{ hooks: Array<Record<string, unknown>> }> };
    };
    const owned = config.hooks.PreToolUse.flatMap((group) => group.hooks)
      .filter((handler) => handler.command === stableNodePath());
    expect(owned).toHaveLength(1);
  });

  test("reinstall migrates a signed v1 single-handler manifest without rotating its lease or removing user hooks", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    writeJson(paths.config, {
      hooks: {
        PostToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "npm test" }] }],
      },
    });
    const options = {
      workspace,
      provider: "claude-code" as const,
      agentId: "migration-agent",
      bridgeBase: "http://localhost:3212",
    };
    installHookIntegration(options);
    const leaseBefore = readFileSync(paths.token, "utf8");
    const v2 = readJson(paths.manifest) as Record<string, any>;
    const config = readJson(paths.config) as {
      hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    };
    config.hooks.PostToolUse = config.hooks.PostToolUse!.filter((group) =>
      !group.hooks.some((handler) => String(handler.statusMessage).startsWith("AMC Observe")),
    );
    delete config.hooks.PostToolUseFailure;
    // A v1 installation predates the session hooks too: only its PreToolUse handler is AMC's.
    for (const eventName of CLAUDE_OBSERVE_SESSION_HOOKS) delete config.hooks[eventName];
    const configText = `${JSON.stringify(config, null, 2)}\n`;
    writeFileSync(paths.config, configText, "utf8");
    const preToolHandler = v2.handlers.find((row: { eventName: string }) => row.eventName === "PreToolUse");
    const { handlers: _handlers, observation: v2Observation, ...common } = v2;
    writeJson(paths.manifest, {
      ...common,
      v: 1,
      source: {
        provider: "claude-code",
        contract: "Claude Code project-local PreToolUse command hook",
        url: CLAUDE_CODE_HOOK_SOURCE.url,
        reference: CLAUDE_CODE_HOOK_SOURCE.reference,
      },
      configSha256: sha256Hex(Buffer.from(configText, "utf8")),
      handlerSha256: preToolHandler.handlerSha256,
      observation: {
        eventType: "action.requested",
        controlDecision: v2Observation.controlDecision,
        rawProviderInputForwarded: false,
        correlation: "provider-call-id",
      },
    });
    signFileWithAuditor(workspace, paths.manifest);

    const legacyStatus = getHookIntegrationStatus({ workspace, provider: "claude-code" });
    expect(legacyStatus.state).toBe("drifted");
    expect(legacyStatus.issues).toContain("legacy single-handler manifest requires reinstall for terminal lifecycle coverage");

    const migrated = installHookIntegration(options);
    expect(migrated.changed).toBe(true);
    expect(readFileSync(paths.token, "utf8")).toBe(leaseBefore);
    const migratedManifest = readJson(paths.manifest) as { v: number; handlers: unknown[] };
    expect(migratedManifest.v).toBe(2);
    expect(migratedManifest.handlers).toHaveLength(3 + CLAUDE_OBSERVE_SESSION_HOOKS.length);
    const migratedConfig = readJson(paths.config) as {
      hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    };
    expect(migratedConfig.hooks.PostToolUse).toHaveLength(2);
    expect(migratedConfig.hooks.PostToolUse!.some((group) =>
      group.hooks.some((handler) => handler.command === "npm test"),
    )).toBe(true);
    expect(getHookIntegrationStatus({ workspace, provider: "claude-code" }).state).toBe("installed");
  });

  test("control mode adds the session hooks, reinstalls byte-identically and removes only AMC's handlers (P1-23)", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    const userHooks = { PostToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "npm test" }] }], Stop: [{ hooks: [{ type: "command", command: "say done" }] }] };
    writeJson(paths.config, { hooks: userHooks });
    const options = { workspace, provider: "claude-code" as const, agentId: "session-hooks-agent", mode: "control" as const, claudeCodeInstall: boundClaudeCode() };
    const plan = installHookIntegration({ ...options, dryRun: true });
    installHookIntegration(options);
    // The dry run's `hooks` block is exactly what the install wrote (the managed-settings guide copies it unchanged).
    const written = readJson(paths.config) as { hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>> };
    for (const [event, groups] of Object.entries(plan.hooks as Record<string, Array<{ matcher: string; hooks: unknown[] }>>)) {
      expect(written.hooks[event]).toContainEqual(groups[0]);
    }

    const config = readJson(paths.config) as { hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>> };
    expect(Object.keys(config.hooks).sort()).toEqual(["PostToolUse", "PostToolUseFailure", "PreToolUse", "SessionStart", "Stop", "UserPromptSubmit"]);
    // The bridge reads these markers without loading the installer, so they are literals; they must name the integration ids.
    expect([CLAUDE_STATUS_MESSAGE, CLAUDE_CONTROL_STATUS_MESSAGE]).toEqual([`AMC Observe [${HOOK_INTEGRATION_ID}]`, `AMC Control [${HOOK_CONTROL_INTEGRATION_ID}]`]);
    const owned = Object.values(config.hooks).flat().flatMap((group) => group.hooks).filter((handler) => handler.statusMessage === CLAUDE_CONTROL_STATUS_MESSAGE);
    expect(owned).toHaveLength(6);
    // One handler per event, identical but for the event it names, which the forwarder enforces.
    for (const [event, groups] of Object.entries(config.hooks)) {
      for (const handler of groups.flatMap((group) => group.hooks).filter((row) => row.statusMessage === CLAUDE_CONTROL_STATUS_MESSAGE)) {
        expect((handler.args as string[]).slice(-2), event).toEqual(["--event", event]);
        expect(handler).toMatchObject({ type: "command", command: process.execPath, timeout: 10, onFailure: "block" });
      }
    }
    for (const groups of Object.values(config.hooks)) expect(groups.every((group) => group.hooks.some((row) => row.statusMessage !== CLAUDE_CONTROL_STATUS_MESSAGE) || group.matcher === "*")).toBe(true);
    const manifest = readJson(paths.manifest) as { handlers: Array<{ eventName: string; phase: string }>; claudeCode: Record<string, any> };
    expect(manifest.handlers.map((row) => [row.eventName, row.phase])).toEqual([["PostToolUse", "completed"], ["PostToolUseFailure", "failed"],
      ["PreToolUse", "requested"], ["SessionStart", "session-start"], ["Stop", "turn-end"], ["UserPromptSubmit", "prompt-submit"]]);
    expect(manifest.claudeCode).toEqual({ forwarder: { path: (owned[0]!.args as string[])[0], sha256: sha256Hex(readFileSync((owned[0]!.args as string[])[0]!)) },
      install: boundClaudeCode() });

    const configBytes = readFileSync(paths.config);
    const manifestBytes = readFileSync(paths.manifest);
    expect(installHookIntegration(options).changed).toBe(false);
    expect(readFileSync(paths.config).equals(configBytes)).toBe(true);
    expect(readFileSync(paths.manifest).equals(manifestBytes)).toBe(true);

    removeHookIntegration({ workspace, provider: "claude-code" });
    expect(readJson(paths.config)).toEqual({ hooks: userHooks });
  });

  test("reinstall migrates a signed command: amc handler and leaves foreign handlers byte-identical", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    const foreign = { matcher: "Bash", hooks: [{ type: "command", command: "amc", args: ["user", "owned"], timeout: 3 }] };
    writeJson(paths.config, { hooks: { PreToolUse: [foreign] } });
    const options = {
      workspace,
      provider: "claude-code" as const,
      agentId: "amc-path-agent",
      bridgeBase: "http://127.0.0.1:3212",
      mode: "control" as const,
    };
    installHookIntegration(options);

    // Rewrite the signed installation into the earlier PATH-lookup handler form.
    const config = readJson(paths.config) as {
      hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    };
    for (const groups of Object.values(config.hooks)) {
      for (const group of groups) {
        group.hooks = group.hooks.map(({ onFailure: _onFailure, ...handler }) => String(handler.statusMessage).startsWith("AMC Control")
          ? { ...handler, command: "amc", args: ["connect", "hooks", "forward", ...(handler.args as string[]).slice(1)], timeout: 10 }
          : handler);
      }
    }
    const legacyText = `${JSON.stringify(config, null, 2)}\n`;
    writeFileSync(paths.config, legacyText, "utf8");
    const legacyHandler = config.hooks.PreToolUse!.flatMap((group) => group.hooks)
      .find((handler) => String(handler.statusMessage).startsWith("AMC Control"))!;
    expect(legacyHandler.command).toBe("amc");
    expect((legacyHandler.args as string[])[0]).toBe("connect");
    const manifest = readJson(paths.manifest) as Record<string, any>;
    // Each event's legacy handler (P1-23 handlers name their event, so each has its own digest).
    const legacyHashFor = (event: string) => sha256Hex(canonicalize(config.hooks[event]!.flatMap((group) => group.hooks)
      .find((handler) => String(handler.statusMessage).startsWith("AMC Control"))!));
    writeJson(paths.manifest, {
      ...manifest,
      configSha256: sha256Hex(Buffer.from(legacyText, "utf8")),
      handlers: manifest.handlers.map((row: Record<string, unknown>) => ({ ...row, handlerSha256: legacyHashFor(String(row.eventName)) })),
    });
    signFileWithAuditor(workspace, paths.manifest);
    expect(getHookIntegrationStatus({ workspace, provider: "claude-code" }).state).toBe("installed");
    const foreignBefore = JSON.stringify(config.hooks.PreToolUse![0]);

    const migrated = installHookIntegration(options);

    expect(migrated.changed).toBe(true);
    const after = readJson(paths.config) as {
      hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>;
    };
    expect(JSON.stringify(after.hooks.PreToolUse![0])).toBe(foreignBefore);
    const owned = Object.values(after.hooks).flat().flatMap((group) => group.hooks)
      .filter((handler) => String(handler.statusMessage).startsWith("AMC Control"));
    // Control mode: the three tool hooks plus SessionStart, Stop and UserPromptSubmit (P1-23).
    expect(owned).toHaveLength(6);
    for (const handler of owned) {
      expect(handler.command).toBe(process.execPath);
      expect((handler.args as string[])[0]).toMatch(/[\\/]dist[\\/]adapters[\\/]hookForwarder\.js$/);
      expect(handler.onFailure).toBe("block");
    }
    expect(Object.values(after.hooks).flat().flatMap((group) => group.hooks)
      .filter((handler) => handler.command === "amc")).toEqual([foreign.hooks[0]]);
    expect(getHookIntegrationStatus({ workspace, provider: "claude-code" }).state).toBe("installed");
  });

  test("installs and removes Gemini CLI hooks while preserving user config", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "gemini-cli");
    writeJson(paths.config, {
      theme: "ANSI",
      hooks: {
        AfterTool: [{ matcher: "write_file", hooks: [{ name: "user-hook", type: "command", command: "npm test" }] }]
      }
    });

    const installed = installHookIntegration({
      workspace,
      provider: "gemini-cli",
      agentId: "gemini-agent"
    });

    expect(installed.source).toEqual(GEMINI_CLI_HOOK_SOURCE);
    const config = readJson(paths.config) as {
      theme: string;
      hooks: Record<string, Array<{ matcher: string; hooks: Array<Record<string, unknown>> }>>;
    };
    expect(config.theme).toBe("ANSI");
    expect(config.hooks.AfterTool).toHaveLength(2);
    const handler = config.hooks.BeforeTool[0]!.hooks[0]!;
    expect(handler.name).toBe("amc-observe-v1");
    expect(handler.command).toContain("amc connect hooks forward");
    expect(handler.command).not.toContain(readFileSync(paths.token, "utf8").trim());

    const removed = removeHookIntegration({ workspace, provider: "gemini-cli" });
    expect(removed.applied).toBe(true);
    const after = readJson(paths.config) as {
      theme: string;
      hooks: Record<string, unknown[]>;
    };
    expect(after.theme).toBe("ANSI");
    expect(after.hooks.AfterTool).toHaveLength(1);
    expect(after.hooks.BeforeTool).toBeUndefined();
    expect(existsSync(paths.token)).toBe(false);
    expect(existsSync(paths.manifest)).toBe(false);
    expect(existsSync(paths.signature)).toBe(false);
    expect(existsSync(paths.ignore)).toBe(false);
    expect(getHookIntegrationStatus({ workspace, provider: "gemini-cli" }).state).toBe("not-installed");
  });

  test("keeps observation as the default and refuses remote raw-input control mode", () => {
    const workspace = newWorkspace();
    const observed = installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "observed-default",
    });
    expect(observed.mode).toBe("observe");
    expect(observed.lease.scopes).toEqual(["hook:observe"]);
    expect(getHookIntegrationStatus({ workspace, provider: "claude-code" }).mode).toBe("observe");

    expect(() => installHookIntegration({
      workspace: newWorkspace(),
      provider: "gemini-cli",
      agentId: "remote-control",
      bridgeBase: "https://control.example.test",
      mode: "control",
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({
      code: "HOOK_CONTROL_REMOTE_UNSUPPORTED",
    }));
  });

  test.each(["claude-code", "pi"] as const)("holds signed setup if %s cannot log the signing event", provider => {
    const workspace = newWorkspace();
    const input = { workspace, provider, agentId: "interrupted-hooks", mode: "control" as const };
    const append = logChain.appendTransparencyEntry;
    const broken = vi.spyOn(logChain, "appendTransparencyEntry").mockImplementation(entry => {
      if (entry.type === "APPROVAL_POLICY_SIGNED") throw new Error("policy history unavailable");
      return append(entry);
    });
    try { expect(() => installHookIntegration(input)).toThrow(/policy history unavailable/); }
    finally { broken.mockRestore(); }
    const signature = readFileSync(approvalPolicySigPath(workspace));
    expect(verifyApprovalPolicySignature(workspace).valid).toBe(false);
    expect(() => installHookIntegration(input)).toThrow(/signing event|original signed|policy signature/i);
    expect(readFileSync(approvalPolicySigPath(workspace))).toEqual(signature);
  });


  test.each(["claude-code", "pi"] as const)("keeps the first signed rules on a late %s failure so retry is safe", provider => {
    const workspace = newWorkspace();
    const input = { workspace, provider, agentId: "retry-hooks", mode: "control" as const };
    const broken = vi.spyOn(orgSigner, "signFileWithAuditor").mockImplementationOnce(() => {
      throw new Error("manifest signing offline");
    });
    try { expect(() => installHookIntegration(input)).toThrow(/manifest signing offline/); }
    finally { broken.mockRestore(); }
    const signature = readFileSync(approvalPolicySigPath(workspace));
    expect(installHookIntegration(input).applied).toBe(true);
    expect(readFileSync(approvalPolicySigPath(workspace))).toEqual(signature);
  });

  test("control install holds when earlier signed rules have disappeared", () => {
    const workspace = newWorkspace();
    initApprovalPolicy(workspace);
    rmSync(approvalPolicyPath(workspace));
    rmSync(approvalPolicySigPath(workspace));
    for (const dryRun of [true, false]) {
      expect(() => installHookIntegration({ workspace, provider: "claude-code", agentId: "prior-control", mode: "control", dryRun }))
        .toThrow(expect.objectContaining({ code: "HOOK_CONTROL_POLICY_INVALID" }));
    }
    expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
    expect(existsSync(hookPaths(workspace, "claude-code").token)).toBe(false);
  });

  test("upgrades observation to control by rotating and revoking the narrow lease exactly once", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "mode-upgrade-agent",
    });
    const oldToken = readFileSync(paths.token, "utf8").trim();
    const oldLease = decodeLease(oldToken);

    const plan = installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "mode-upgrade-agent",
      mode: "control",
      dryRun: true,
    });
    expect(plan.files.slice(-2)).toEqual([
      { path: approvalPolicyPath(workspace), action: "would-create", sensitive: false },
      { path: approvalPolicySigPath(workspace), action: "would-create", sensitive: false },
    ]);
    expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
    expect(existsSync(approvalPolicySigPath(workspace))).toBe(false);

    const upgraded = installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "mode-upgrade-agent",
      mode: "control",
    });
    expect(upgraded).toMatchObject({ mode: "control", applied: true, changed: true });
    expect(upgraded.lease.scopes).toEqual(["hook:observe", "hook:control"]);
    expect(upgraded.files.slice(-2)).toEqual([
      { path: approvalPolicyPath(workspace), action: "create", sensitive: false },
      { path: approvalPolicySigPath(workspace), action: "create", sensitive: false },
    ]);
    expect(existsSync(approvalPolicyPath(workspace))).toBe(true);
    expect(existsSync(approvalPolicySigPath(workspace))).toBe(true);
    const nextToken = readFileSync(paths.token, "utf8").trim();
    const nextLease = decodeLease(nextToken);
    expect(nextLease.leaseId).not.toBe(oldLease.leaseId);
    expect(nextLease.scopes).toEqual(["hook:observe", "hook:control"]);
    expect(loadLeaseRevocations(workspace).revocations).toContainEqual(expect.objectContaining({
      leaseId: oldLease.leaseId,
      reason: "AMC provider hook integration lease rotated",
    }));

    const repeated = installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "mode-upgrade-agent",
      mode: "control",
    });
    expect(repeated).toMatchObject({ mode: "control", applied: false, changed: false });
    expect(readFileSync(paths.token, "utf8").trim()).toBe(nextToken);
    expect(repeated.files.slice(-2).every((row) => row.action === "unchanged")).toBe(true);
  });

  test("binds signed control manifests to each provider's exact native outcome set", () => {
    for (const provider of ["claude-code", "gemini-cli"] as const) {
      const workspace = newWorkspace();
      const paths = hookPaths(workspace, provider);
      installHookIntegration({ workspace, provider, agentId: `${provider}-outcomes`, mode: "control" });
      const manifest = readJson(paths.manifest) as {
        control: { providerOutcomes: string[] };
      };
      // Control answers allow or deny only: every ask is denied, Claude Code's included (P1-23).
      expect(manifest.control.providerOutcomes).toEqual(["allow", "deny"]);

      manifest.control.providerOutcomes = ["allow", "deny", "ask"];
      writeJson(paths.manifest, manifest);
      signFileWithAuditor(workspace, paths.manifest);

      expect(getHookIntegrationStatus({ workspace, provider })).toMatchObject({
        state: "invalid",
        manifestValid: false,
      });
    }
  });

  test("preserves unrelated CRLF gitignore rules across install and removal", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    const original = "node_modules/\r\n.env\r\n";
    writeFileSync(paths.ignore, original, "utf8");

    installHookIntegration({ workspace, provider: "claude-code", agentId: "ignore-preserve-agent" });
    const installed = readFileSync(paths.ignore, "utf8");
    expect(installed).toContain("node_modules/\r\n.env\r\n");
    expect(installed).toContain("# AMC managed hook credentials\r\n.amc/hooks/\r\n");

    removeHookIntegration({ workspace, provider: "claude-code" });
    expect(readFileSync(paths.ignore, "utf8")).toBe(original);
  });

  test("removal deletes the .claude folder only when the install made it and it is empty (CLI-26)", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    installHookIntegration({ workspace, provider: "claude-code", agentId: "folder-agent" });
    removeHookIntegration({ workspace, provider: "claude-code" });
    expect(existsSync(dirname(paths.config))).toBe(false);
    mkdirSync(dirname(paths.config));
    installHookIntegration({ workspace, provider: "claude-code", agentId: "folder-agent" });
    removeHookIntegration({ workspace, provider: "claude-code" });
    expect(existsSync(dirname(paths.config))).toBe(true);
  });

  test("a Claude Code hook run from a folder below the project uses CLAUDE_PROJECT_DIR (M-11)", () => {
    expect(hookWorkspace("claude-code", { CLAUDE_PROJECT_DIR: "/project" }, "/project/sub")).toBe("/project");
    expect(hookWorkspace("claude-code", { CLAUDE_PROJECT_DIR: "relative" }, "/project/sub")).toBe("/project/sub");
    expect(hookWorkspace("gemini-cli", { CLAUDE_PROJECT_DIR: "/project" }, "/elsewhere")).toBe("/elsewhere");
  });

  test("removal preserves post-install user changes and revokes the dedicated lease", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    installHookIntegration({ workspace, provider: "claude-code", agentId: "remove-agent" });
    const payload = decodeLease(readFileSync(paths.token, "utf8").trim());
    const config = readJson(paths.config);
    config.permissions = { deny: ["Bash(rm -rf *)"] };
    writeJson(paths.config, config);

    removeHookIntegration({ workspace, provider: "claude-code" });

    const after = readJson(paths.config) as {
      permissions: { deny: string[] };
      hooks?: Record<string, unknown>;
    };
    expect(after.permissions.deny).toEqual(["Bash(rm -rf *)"]);
    expect(after.hooks?.PreToolUse).toBeUndefined();
    expect(loadLeaseRevocations(workspace).revocations).toContainEqual(expect.objectContaining({
      leaseId: payload.leaseId,
      reason: "AMC provider hook integration removed"
    }));
  });

  test("detects owned-handler drift and refuses destructive removal", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    installHookIntegration({ workspace, provider: "claude-code", agentId: "drift-agent" });
    const config = readJson(paths.config) as {
      hooks: { PreToolUse: Array<{ hooks: Array<Record<string, unknown>> }> };
    };
    const handler = config.hooks.PreToolUse[0]!.hooks[0]!;
    handler.args = [...(handler.args as string[]), "--unexpected"];
    writeJson(paths.config, config);

    const status = getHookIntegrationStatus({ workspace, provider: "claude-code" });
    expect(status.state).toBe("drifted");
    expect(status.issues).toContain("managed hook handler set differs from the signed installation manifest");
    expect(() => removeHookIntegration({ workspace, provider: "claude-code" })).toThrowError(
      expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_OWNERSHIP_CONFLICT" })
    );
    expect(existsSync(paths.token)).toBe(true);
    expect(existsSync(paths.manifest)).toBe(true);
  });

  test("fails closed when the installation manifest signature is tampered", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "gemini-cli");
    installHookIntegration({ workspace, provider: "gemini-cli", agentId: "signed-agent" });
    const manifest = readJson(paths.manifest);
    manifest.agentId = "attacker";
    writeJson(paths.manifest, manifest);

    const status = getHookIntegrationStatus({ workspace, provider: "gemini-cli" });
    expect(status.state).toBe("invalid");
    expect(status.manifestValid).toBe(false);
    expect(() => removeHookIntegration({ workspace, provider: "gemini-cli" })).toThrowError(
      expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_MANIFEST_INVALID" })
    );
  });

  test("rejects duplicate JSON keys before changing config or issuing a token", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "gemini-cli");
    mkdirSync(dirname(paths.config), { recursive: true });
    writeFileSync(paths.config, '{"hooks":{},"hooks":{}}\n', "utf8");

    expect(() => installHookIntegration({
      workspace,
      provider: "gemini-cli",
      agentId: "ambiguous-agent"
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_CONFIG_AMBIGUOUS" }));
    expect(existsSync(paths.token)).toBe(false);
    expect(existsSync(paths.manifest)).toBe(false);
    expect(readFileSync(paths.config, "utf8")).toBe('{"hooks":{},"hooks":{}}\n');
  });

  test("rejects symlinked provider config directories that escape the workspace", () => {
    const workspace = newWorkspace();
    const outside = mkdtempSync(join(tmpdir(), "amc-hooks-outside-"));
    roots.push(outside);
    symlinkSync(outside, join(workspace, ".claude"));

    expect(() => installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "symlink-agent"
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_PATH_UNSAFE" }));
    expect(existsSync(join(outside, "settings.local.json"))).toBe(false);
  });

  test("refuses a control install that would run AMC from the purgeable npx cache", () => {
    const npxPackage = join(tmpdir(), "_npx", "0a1b2c3d", "node_modules", "agent-maturity-compass");
    const npxModuleUrl = pathToFileURL(join(npxPackage, "dist", "adapters", "hookIntegration.js")).href;

    expect(() => amcCliScriptPath("control", npxModuleUrl))
      .toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_PATH_UNSAFE" }));
    expect(amcCliScriptPath("observe", npxModuleUrl)).toBe(join(npxPackage, "dist", "cli.js"));
    expect(amcCliScriptPath("control")).toBe(fileURLToPath(new URL("../dist/cli.js", import.meta.url)));
  });

  test("recovers a stale installer lock but serializes a current writer", () => {
    const workspace = newWorkspace();
    const lock = join(workspace, ".amc", "hooks", "claude-code.lock");
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, '{"pid":999999,"createdTs":1}\n', { encoding: "utf8", mode: 0o600 });
    const stale = new Date(Date.now() - 10 * 60_000);
    utimesSync(lock, stale, stale);

    expect(() => installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "stale-lock-agent"
    })).not.toThrow();
    expect(existsSync(lock)).toBe(false);

    writeFileSync(lock, `${JSON.stringify({ pid: process.pid, createdTs: Date.now() })}\n`, { encoding: "utf8", mode: 0o600 });
    expect(() => installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "stale-lock-agent"
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_INSTALL_BUSY" }));
  });

  test("rejects unsupported providers and remote plaintext HTTP", () => {
    const workspace = newWorkspace();
    expect(() => installHookIntegration({
      workspace,
      // Codex installs in observe mode since P2-17; Cursor still has no pinned hook contract.
      provider: "cursor" as "claude-code",
      agentId: "unsupported-agent"
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_PROVIDER_UNSUPPORTED", message: expect.stringContaining("codex") }));
    expect(() => installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "secure-agent",
      bridgeBase: "http://example.com:3212"
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_BRIDGE_INSECURE" }));
    expect(() => installHookIntegration({
      workspace,
      provider: "claude-code",
      agentId: "secure-agent",
      bridgeBase: "https://bridge.example.com",
      dryRun: true
    })).not.toThrow();
  });

  test("maps Claude Code input to a strict privacy-minimal observed event", () => {
    const rawInput = JSON.stringify({
      session_id: "session-private-123",
      transcript_path: "/private/transcript.jsonl",
      cwd: "/private/customer/repository",
      permission_mode: "default",
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "toolu_01ABC123",
      tool_input: {
        command: "deploy --token sk-secret-value",
        api_key: "sk-secret-value"
      }
    });

    const event = mapProviderHookEvent({
      provider: "claude-code",
      agentId: "mapped-agent",
      rawInput,
      observedAt: Date.parse("2026-07-10T18:00:00.000Z")
    });

    expect(() => observedAepActionEventSchema.parse(event)).not.toThrow();
    expect(event.type).toBe("action.requested");
    expect(event.hook).toBe("PreToolUse");
    expect(event.agent).toEqual(expect.objectContaining({ slug: "mapped-agent", surface: "claude-code" }));
    expect(event.session?.id).not.toBe("session-private-123");
    // AMC derives the action id from the session and tool_use_id (P1-23); the raw ids are not stored.
    expect(event.action.id).toBe(claudeActionId("session-private-123", "toolu_01ABC123"));
    expect(event.tool).toEqual(expect.objectContaining({ type: "native", name: "Bash" }));
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("sk-secret-value");
    expect(serialized).not.toContain("/private/customer/repository");
    expect(serialized).not.toContain("/private/transcript.jsonl");
    expect(serialized).not.toContain("session-private-123");
    expect(serialized).not.toContain("deploy");
  });

  test("maps Gemini CLI input without pretending it has a provider call ID", () => {
    const event = mapProviderHookEvent({
      provider: "gemini-cli",
      agentId: "gemini-mapped-agent",
      observedAt: Date.parse("2026-07-10T18:00:00.000Z"),
      rawInput: JSON.stringify({
        session_id: "gemini-session",
        transcript_path: "/private/gemini.jsonl",
        cwd: "/private/project",
        hook_event_name: "BeforeTool",
        timestamp: "2026-07-10T18:00:00.000Z",
        tool_name: "write_file",
        tool_input: { file_path: "/private/.env", content: "SECRET=hidden" }
      })
    });

    expect(() => observedAepActionEventSchema.parse(event)).not.toThrow();
    expect(event.hook).toBe("BeforeTool");
    expect(event.action.id).toMatch(/^action_[a-f0-9]{32}$/);
    expect(event.tool?.name).toBe("write_file");
    expect(JSON.stringify(event)).not.toContain("SECRET=hidden");
    expect(JSON.stringify(event)).not.toContain("/private/.env");
  });

  test("maps Claude terminal hooks to the original provider action without retaining result or error content", () => {
    const completed = mapProviderHookEvent({
      provider: "claude-code",
      agentId: "claude-terminal-agent",
      observedAt: Date.parse("2026-07-10T18:01:00.000Z"),
      rawInput: JSON.stringify({
        session_id: "private-session",
        hook_event_name: "PostToolUse",
        tool_name: "Write",
        tool_use_id: "toolu_terminal_01",
        tool_input: { file_path: "/private/customer.txt", content: "secret input" },
        tool_response: { ok: true, content: "secret output" },
      }),
    });
    const failed = mapProviderHookEvent({
      provider: "claude-code",
      agentId: "claude-terminal-agent",
      observedAt: Date.parse("2026-07-10T18:02:00.000Z"),
      rawInput: JSON.stringify({
        session_id: "private-session",
        hook_event_name: "PostToolUseFailure",
        tool_name: "Write",
        tool_use_id: "toolu_terminal_01",
        tool_input: { file_path: "/private/customer.txt", content: "secret input" },
        error: "secret provider error",
      }),
    });

    expect(completed.type).toBe("action.completed");
    expect(completed.action).toEqual(expect.objectContaining({ id: claudeActionId("private-session", "toolu_terminal_01"), status: "success" }));
    expect(failed.type).toBe("action.failed");
    expect(failed.action).toEqual(expect.objectContaining({
      id: claudeActionId("private-session", "toolu_terminal_01"),
      status: "failure",
      error: { code: "PROVIDER_TOOL_FAILURE" },
    }));
    const serialized = JSON.stringify([completed, failed]);
    for (const privateValue of ["secret input", "secret output", "secret provider error", "/private/customer.txt", "private-session"]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  test("requires an explicitly resolved unmatched request before mapping Gemini terminal hooks", () => {
    const rawInput = JSON.stringify({
      session_id: "private-gemini-session",
      hook_event_name: "AfterTool",
      timestamp: "2026-07-10T18:03:00.000Z",
      tool_name: "write_file",
      tool_input: { file_path: "/private/customer.txt", content: "secret input" },
      tool_response: { error: "secret provider error" },
    });

    expect(() => mapProviderHookEvent({
      provider: "gemini-cli",
      agentId: "gemini-terminal-agent",
      rawInput,
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_CORRELATION_REQUIRED" }));

    const event = mapProviderHookEvent({
      provider: "gemini-cli",
      agentId: "gemini-terminal-agent",
      rawInput,
      resolvedActionId: "action_resolved_01",
    });
    expect(event.type).toBe("action.failed");
    expect(event.action).toEqual(expect.objectContaining({
      id: "action_resolved_01",
      status: "failure",
      error: { code: "PROVIDER_TOOL_FAILURE" },
    }));
    expect(JSON.stringify(event)).not.toContain("secret provider error");
    expect(JSON.stringify(event)).not.toContain("secret input");
  });

  test("delivers an installed hook through the real Bridge into a verifiable ledger receipt", async () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    const port = await freePort();
    const bridgeBase = `http://127.0.0.1:${port}`;
    const bridge = await startBridgeServer({
      workspace,
      host: "127.0.0.1",
      port,
      gatewayBaseUrl: "http://127.0.0.1:1"
    });
    try {
      installHookIntegration({
        workspace,
        provider: "claude-code",
        agentId: "bridge-e2e-agent",
        bridgeBase
      });
      const delivered = await forwardProviderHookEvent({
        workspace,
        provider: "claude-code",
        agentId: "bridge-e2e-agent",
        bridgeBase,
        tokenFile: paths.token,
        rawInput: JSON.stringify({
          session_id: "private-session",
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_use_id: "toolu_bridge_01",
          tool_input: { file_path: "/private/customer.txt" }
        })
      });

      expect(delivered.status).toBe(201);
      expect(delivered.idempotentReplay).toBe(false);
      const ledger = openLedger(workspace);
      const events = ledger.getAllEvents();
      ledger.close();
      expect(events).toHaveLength(1);
      expect(events[0]?.event_type).toBe("tool_action");
      const metadata = JSON.parse(events[0]!.meta_json) as { receipt: string; receipt_id: string };
      const receipt = verifyReceipt(metadata.receipt, getPublicKeyHistory(workspace, "monitor"));
      expect(receipt.ok).toBe(true);
      expect(metadata.receipt_id).toBe(delivered.receiptId);
      expect(receipt.payload?.receipt_id).toBe(delivered.receiptId);
      expect(JSON.stringify(metadata)).not.toContain("/private/customer.txt");
    } finally {
      await bridge.close();
    }
  });

  test("correlates one Gemini terminal hook through the Bridge and rejects ambiguous matches without writing a terminal event", async () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "gemini-cli");
    const port = await freePort();
    const bridgeBase = `http://127.0.0.1:${port}`;
    const bridge = await startBridgeServer({
      workspace,
      host: "127.0.0.1",
      port,
      gatewayBaseUrl: "http://127.0.0.1:1",
    });
    try {
      installHookIntegration({
        workspace,
        provider: "gemini-cli",
        agentId: "gemini-lifecycle-agent",
        bridgeBase,
      });
      const token = readFileSync(paths.token, "utf8").trim();
      const ambiguousCorrelationBody = `{"provider":"gemini-cli","provider":"claude-code","correlationSha256":"${"a".repeat(64)}"}`;
      const ambiguousCorrelationResponse = await fetch(`${bridgeBase}/bridge/hooks/aep/0.1/correlation`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: ambiguousCorrelationBody,
      });
      expect(ambiguousCorrelationResponse.status).toBe(400);
      expect(await ambiguousCorrelationResponse.json()).toEqual(expect.objectContaining({
        code: "HOOK_JSON_AMBIGUOUS",
      }));
      const requestInput = {
        session_id: "private-gemini-session",
        hook_event_name: "BeforeTool",
        timestamp: new Date().toISOString(),
        tool_name: "read_file",
        tool_input: { file_path: "/private/customer.txt" },
      };
      const requested = await forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "gemini-lifecycle-agent",
        bridgeBase,
        tokenFile: paths.token,
        rawInput: JSON.stringify(requestInput),
      });
      const terminal = await forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "gemini-lifecycle-agent",
        bridgeBase,
        tokenFile: paths.token,
        rawInput: JSON.stringify({
          ...requestInput,
          hook_event_name: "AfterTool",
          timestamp: new Date(Date.now() + 1).toISOString(),
          tool_response: { result: "private output" },
        }),
      });

      expect(terminal.actionId).toBe(requested.actionId);
      expect(terminal.sourceEventType).toBe("action.completed");

      const duplicateRequest = {
        ...requestInput,
        timestamp: new Date(Date.now() + 2).toISOString(),
      };
      await forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "gemini-lifecycle-agent",
        bridgeBase,
        tokenFile: paths.token,
        rawInput: JSON.stringify(duplicateRequest),
      });
      await forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "gemini-lifecycle-agent",
        bridgeBase,
        tokenFile: paths.token,
        rawInput: JSON.stringify({
          ...duplicateRequest,
          timestamp: new Date(Date.now() + 3).toISOString(),
        }),
      });

      await expect(forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "gemini-lifecycle-agent",
        bridgeBase,
        tokenFile: paths.token,
        rawInput: JSON.stringify({
          ...duplicateRequest,
          hook_event_name: "AfterTool",
          timestamp: new Date(Date.now() + 4).toISOString(),
          tool_response: { result: "must not be retained" },
        }),
      })).rejects.toMatchObject({ code: "HOOK_CORRELATION_REQUIRED" });

      const ledger = openLedger(workspace);
      const metas = ledger.getAllEvents().map((event) => JSON.parse(event.meta_json) as {
        sourceEventType?: string;
        actionId?: string;
      });
      ledger.close();
      expect(metas.filter((meta) => meta.sourceEventType === "action.completed")).toHaveLength(1);
      expect(JSON.stringify(metas)).not.toContain("private output");
      expect(JSON.stringify(metas)).not.toContain("must not be retained");
    } finally {
      await bridge.close();
    }
  });

  test("forwards one byte-identical event across a transient retry without following redirects", async () => {
    const workspace = newWorkspace();
    const tokenFile = hookPaths(workspace, "claude-code").token;
    const bodies: Buffer[] = [];
    const auth: Array<string | undefined> = [];
    let requests = 0;
    const receiver = await listen((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on("end", () => {
        requests += 1;
        bodies.push(Buffer.concat(chunks));
        auth.push(req.headers.authorization);
        if (requests === 1) {
          res.statusCode = 503;
          res.end('{"error":"retry"}');
          return;
        }
        res.statusCode = 201;
        res.setHeader("content-type", "application/json");
        res.end('{"ok":true,"observed":true,"receiptId":"receipt-1","idempotentReplay":false}');
      });
    });

    try {
      installHookIntegration({
        workspace,
        provider: "claude-code",
        agentId: "forward-agent",
        bridgeBase: receiver.base
      });
      const delivered = await forwardProviderHookEvent({
        workspace,
        provider: "claude-code",
        agentId: "forward-agent",
        bridgeBase: receiver.base,
        tokenFile,
        rawInput: JSON.stringify({
          session_id: "session-1",
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_use_id: "toolu_01",
          tool_input: { command: "echo secret-value" }
        }),
        observedAt: Date.parse("2026-07-10T18:00:00.000Z"),
        retryDelayMs: 0
      });
      expect(delivered.status).toBe(201);
      expect(delivered.receiptId).toBe("receipt-1");
      expect(requests).toBe(2);
      expect(bodies[1]).toEqual(bodies[0]);
      expect(auth[0]).toMatch(/^Bearer /);
      expect(auth[1]).toBe(auth[0]);
      expect(bodies[0]!.toString("utf8")).not.toContain("secret-value");
    } finally {
      await receiver.close();
    }

    let redirectedRequests = 0;
    const redirectTarget = await listen((_req, res) => {
      redirectedRequests += 1;
      res.statusCode = 200;
      res.end("{}");
    });
    const redirector = await listen((_req, res) => {
      res.statusCode = 307;
      res.setHeader("location", `${redirectTarget.base}/stolen`);
      res.end();
    });
    try {
      installHookIntegration({
        workspace,
        provider: "claude-code",
        agentId: "forward-agent",
        bridgeBase: redirector.base
      });
      await expect(forwardProviderHookEvent({
        workspace,
        provider: "claude-code",
        agentId: "forward-agent",
        bridgeBase: redirector.base,
        tokenFile,
        rawInput: JSON.stringify({
          session_id: "session-2",
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_use_id: "toolu_02",
          tool_input: { file_path: "/private/file" }
        }),
        retryDelayMs: 0
      })).rejects.toMatchObject({ code: "HOOK_DELIVERY_FAILED" });
      expect(redirectedRequests).toBe(0);
    } finally {
      await redirector.close();
      await redirectTarget.close();
    }
  });

  test("forwarding refuses arbitrary workspace secrets and unsigned destinations", async () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "gemini-cli");
    let requests = 0;
    const receiver = await listen((_req, res) => {
      requests += 1;
      res.statusCode = 500;
      res.end();
    });
    const rawInput = JSON.stringify({
      session_id: "session-guarded",
      hook_event_name: "BeforeTool",
      tool_name: "read_file",
      tool_input: { file_path: "/private/file" }
    });
    try {
      installHookIntegration({
        workspace,
        provider: "gemini-cli",
        agentId: "guarded-forwarder",
        bridgeBase: receiver.base
      });
      const arbitrarySecret = join(workspace, ".env");
      writeFileSync(arbitrarySecret, "valuable-secret\n", { encoding: "utf8", mode: 0o600 });

      await expect(forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "guarded-forwarder",
        bridgeBase: receiver.base,
        tokenFile: arbitrarySecret,
        rawInput
      })).rejects.toMatchObject({ code: "HOOK_TOKEN_INVALID" });
      await expect(forwardProviderHookEvent({
        workspace,
        provider: "gemini-cli",
        agentId: "guarded-forwarder",
        bridgeBase: "https://untrusted.example.test",
        tokenFile: paths.token,
        rawInput
      })).rejects.toMatchObject({ code: "HOOK_MANIFEST_INVALID" });
      expect(requests).toBe(0);
    } finally {
      await receiver.close();
    }
  });

  test("rejects malformed, ambiguous, and oversized provider hook input", () => {
    const common = {
      provider: "claude-code" as const,
      agentId: "input-agent",
      observedAt: Date.parse("2026-07-10T18:00:00.000Z")
    };
    expect(() => mapProviderHookEvent({ ...common, rawInput: "not-json" })).toThrowError(
      expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_INPUT_INVALID" })
    );
    expect(() => mapProviderHookEvent({
      ...common,
      rawInput: '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_name":"Write"}'
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_INPUT_AMBIGUOUS" }));
    expect(() => mapProviderHookEvent({
      ...common,
      rawInput: JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { content: "x".repeat(262_145) }
      })
    })).toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_INPUT_TOO_LARGE" }));
  });

  test("status reports token permission and lease tamper as invalid", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "claude-code");
    installHookIntegration({ workspace, provider: "claude-code", agentId: "permission-agent" });
    chmodSync(paths.token, 0o644);
    let status = getHookIntegrationStatus({ workspace, provider: "claude-code" });
    expect(status.state).toBe("invalid");
    expect(status.issues).toContain("lease token permissions must be 0600");

    chmodSync(paths.token, 0o600);
    writeFileSync(paths.token, `${readFileSync(paths.token, "utf8").trim()}tampered\n`, { mode: 0o600 });
    status = getHookIntegrationStatus({ workspace, provider: "claude-code" });
    expect(status.state).toBe("invalid");
    expect(status.leaseValid).toBe(false);
    expect(status.issues.some((issue) => issue.startsWith("lease invalid:"))).toBe(true);
  });

  test("status fails closed if Git ignore protection for the bearer lease is removed", () => {
    const workspace = newWorkspace();
    const paths = hookPaths(workspace, "gemini-cli");
    installHookIntegration({ workspace, provider: "gemini-cli", agentId: "ignore-agent" });
    writeFileSync(paths.ignore, "node_modules/\n", "utf8");

    const status = getHookIntegrationStatus({ workspace, provider: "gemini-cli" });
    expect(status.state).toBe("invalid");
    expect(status.issues).toContain(".amc/hooks/ is not protected by .gitignore");
  });
});

describe("AMC Pi hook installation (P1-22)", () => {
  afterEach(removeFixtureWorkspaces);
  const piFiles = (workspace: string) => ({
    extension: join(workspace, ".pi", "extensions", "amc.js"),
    ignore: join(workspace, ".gitignore"),
    token: join(workspace, ".amc", "hooks", "pi.lease"),
    manifest: join(workspace, ".amc", "hooks", "pi.json"),
    signature: join(workspace, ".amc", "hooks", "pi.json.sig"),
  });
  const piModule = fileURLToPath(new URL("../dist/adapters/pi/amcPiExtension.js", import.meta.url));

  test("dry-run lists the exact files and writes nothing", () => {
    const workspace = newWorkspace();
    const files = piFiles(workspace);
    const plan = installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control", dryRun: true });
    expect(plan).toMatchObject({ provider: "pi", mode: "control", dryRun: true, applied: false, changed: true, source: PI_HOOK_SOURCE });
    expect(plan.files.map((file) => [file.path, file.action])).toEqual(Object.values(files).map((path) => [path, "would-create"]));
    expect(Object.values(files).some((path) => existsSync(path))).toBe(false);
    expect(existsSync(join(workspace, ".pi"))).toBe(false);
  });

  test("install writes the extension, a 0600 lease and a signed manifest binding both SHA-256s; reinstall changes nothing", () => {
    const workspace = newWorkspace();
    const files = piFiles(workspace);
    expect(() => installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control", piPackageDir: workspace }))
      .toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_PATH_UNSAFE" }));
    const piPackageDir = fakePiPackage();
    const installed = installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control", piPackageDir });
    expect(installed).toMatchObject({ applied: true, changed: true, lease: { scopes: ["hook:observe", "hook:control"] } });
    expect(installed.limitations.join("\n")).toContain("trusted project");

    const extension = readFileSync(files.extension, "utf8");
    expect(extension).toContain(`import { createAmcPiExtension } from ${JSON.stringify(piModule)};`);
    expect(extension).toContain(`createAmcPiExtension({ workspace: ${JSON.stringify(resolve(workspace))}, mode: "control", piVersion })(pi)`);
    expect(extension).toContain('piVersion = (await import("@earendil-works/pi-coding-agent")).VERSION;');
    expect(statSync(files.token).mode & 0o777).toBe(0o600);
    const manifest = readJson(files.manifest);
    expect(manifest).toMatchObject({
      provider: "pi", mode: "control", extensionPath: ".pi/extensions/amc.js", modulePath: piModule,
      extensionSha256: sha256Hex(readFileSync(files.extension)), moduleSha256: sha256Hex(readFileSync(piModule)),
      createdDirs: [".pi", ".pi/extensions"], qualifiedPiVersions: ["1.0.2", "1.0.4", "1.5.2"],
      receiptPublicKeys: getPurposeKeyHistory(workspace, "receipt"),
      piInstall: { packageDir: piPackageDir, version: "1.0.4", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
      control: { endpoint: "/hooks/control/v1", leaseScope: "hook:control", providerOutcomes: ["allow", "deny", "ask"] },
    });
    expect(readFileSync(files.ignore, "utf8")).toContain(".amc/hooks/");
    expect(getHookIntegrationStatus({ workspace, provider: "pi" })).toMatchObject({ state: "installed", mode: "control", configOwned: true, issues: [] });

    const again = installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control", piPackageDir });
    expect(again).toMatchObject({ changed: false, lease: { leaseId: installed.lease.leaseId } });
  });

  test("control refuses a remote Bridge; observe installs without hook:control", () => {
    const workspace = newWorkspace();
    expect(() => installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control", bridgeBase: "https://bridge.example.com" }))
      .toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_CONTROL_REMOTE_UNSUPPORTED" }));
    const observed = installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent" });
    expect(observed).toMatchObject({ mode: "observe", lease: { scopes: ["hook:observe"] } });
    expect(readFileSync(piFiles(workspace).extension, "utf8")).toContain('mode: "observe"');
  });

  test("status reports an edited extension as drifted and a tampered manifest or lease as invalid", () => {
    const workspace = newWorkspace();
    const files = piFiles(workspace);
    installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control", piPackageDir: fakePiPackage() });
    writeFileSync(files.extension, `${readFileSync(files.extension, "utf8")}// edited\n`);
    expect(getHookIntegrationStatus({ workspace, provider: "pi" })).toMatchObject({
      state: "drifted", configOwned: false, issues: [".pi/extensions/amc.js changed after installation"] });
    expect(() => installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control" }))
      .toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_OWNERSHIP_CONFLICT" }));

    const manifest = readFileSync(files.manifest, "utf8");
    writeFileSync(files.manifest, manifest.replace('"mode": "control"', '"mode": "observe"'));
    expect(getHookIntegrationStatus({ workspace, provider: "pi" })).toMatchObject({ state: "invalid", manifestValid: false });
    writeFileSync(files.manifest, manifest);
    chmodSync(files.token, 0o644);
    expect(getHookIntegrationStatus({ workspace, provider: "pi" }).issues).toContain("lease token permissions must be 0600");
  });

  test("remove deletes only AMC's files and the directories it created, revokes the lease, and refuses an edited extension", () => {
    const workspace = newWorkspace();
    const files = piFiles(workspace);
    writeFileSync(files.ignore, "node_modules/\n");
    const installed = installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", mode: "control" });
    const plan = removeHookIntegration({ workspace, provider: "pi", dryRun: true });
    expect(plan.files.map((file) => file.action)).toEqual(["would-delete", "would-update", "would-delete", "would-delete", "would-delete"]);
    expect(existsSync(files.extension)).toBe(true);

    const removed = removeHookIntegration({ workspace, provider: "pi" });
    expect(removed).toMatchObject({ applied: true, provider: "pi" });
    expect([files.extension, files.token, files.manifest, files.signature].some((path) => existsSync(path))).toBe(false);
    expect(existsSync(join(workspace, ".pi"))).toBe(false);
    expect(readFileSync(files.ignore, "utf8")).toBe("node_modules/\n");
    expect(loadLeaseRevocations(workspace).revocations.map((row) => row.leaseId)).toContain(installed.lease.leaseId);
    expect(getHookIntegrationStatus({ workspace, provider: "pi" }).state).toBe("not-installed");

    const edited = newWorkspace();
    installHookIntegration({ workspace: edited, provider: "pi", agentId: "pi-agent" });
    writeFileSync(piFiles(edited).extension, "export default () => {};\n");
    expect(() => removeHookIntegration({ workspace: edited, provider: "pi" }))
      .toThrowError(expect.objectContaining<Partial<HookIntegrationError>>({ code: "HOOK_OWNERSHIP_CONFLICT" }));
  });

  test("health reports the latest verified Pi observation through the real Bridge", async () => {
    const workspace = newWorkspace();
    const port = await freePort();
    const bridge = await startBridgeServer({ workspace, host: "127.0.0.1", port, gatewayBaseUrl: "http://127.0.0.1:1" });
    try {
      installHookIntegration({ workspace, provider: "pi", agentId: "pi-agent", bridgeBase: `http://127.0.0.1:${port}` });
      expect(inspectHookHealth({ workspace, provider: "pi" }).status).toBe("awaiting_first_event");
      const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
      await createAmcPiExtension({ workspace, mode: "observe", piVersion: "1.0.4" })({ on: (name, handler) => handlers.set(name, handler as never) });
      const ctx = { mode: "print", hasUI: false, sessionManager: { getSessionId: () => "s" }, ui: { confirm: async () => false, notify: () => undefined } };
      await handlers.get("tool_result")!({ toolName: "read", toolCallId: "r1", input: { path: "x" }, isError: false }, ctx);
      expect(inspectHookHealth({ workspace, provider: "pi" })).toMatchObject({
        status: "observed", provider: "pi", evidence: { state: "verified", lastEvent: { eventType: "action.completed" } } });
    } finally {
      await bridge.close();
    }
  });
});
