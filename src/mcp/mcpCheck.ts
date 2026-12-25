/**
 * Does a saved tool program work, and if not, why? Only one that this folder allows is started, and the start stands in the
 * signed record before it happens. What the program says goes to the person alone: never into the record, never to an AI.
 */
import { loadNativeMcpConfiguration, NativeMcpConfigError, resolveNativeMcpServer } from "../setup/nativeMcpConfig.js";
import { shownServerText } from "./mcpAddReview.js";
import { ManagedMcpRefused } from "../managed/managedFloor.js";
import { McpExecutableRefused } from "./mcpExecutablePin.js";
import { wantsSignIn } from "./mcpReviewSteps.js";
import type { ScopedMcpConfig } from "./mcpScopes.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";
import { compareNativeMcpCatalogPins } from "./nativeMcpCatalogPin.js";
import { discoverNativeMcpCatalog, nativeMcpFailureDiagnostics } from "./nativeMcpClient.js";
import { NativeMcpHttpRefused } from "./nativeMcpHttpTransport.js";
import { forgetNotStarted } from "./mcpNotStarted.js";
import { reviewedMcpCatalogPin } from "./nativeMcpReviewPin.js";

export interface McpCheck {
  readonly id: string; readonly scope: ScopedMcpConfig["scope"];
  readonly state: "works" | "changed" | "sign-in" | "failed" | "not-allowed";
  /** One plain line without the name in front. Words of the program in it have every hidden sign made visible. */
  readonly says: string;
  readonly tools?: number; readonly ms?: number;
}

/** Why it did not start, in one line: the program's own last words, or AMC's own sentence. */
export function whyMcpFailed(error: unknown): string {
  const lines = nativeMcpFailureDiagnostics(error)?.split("\n").filter(line => line.trim() !== "") ?? [];
  // Many programs name the reason first and end with their own version or a list of places in their code.
  const last = [...lines].reverse().find(line => /error|refused|cannot|not found|denied|missing/i.test(line) && !/^\s*at /.test(line)) ?? lines.at(-1);
  if (last !== undefined) return shownServerText(last.trim(), 300);
  // Only these carry AMC's own fixed sentences. Everything else could hold text of the program or the network.
  return error instanceof ManagedMcpRefused || error instanceof McpExecutableRefused || error instanceof NativeMcpConfigError || error instanceof NativeMcpHttpRefused
    || (error instanceof Error && error.name === "NativeMcpProtocolRefused") ? error.message : "it could not be started, or it did not answer with its tools.";
}

/** The start file or the program itself is not the one of the yes. That is a change to look at, no failure. */
export const mcpFileChanged = (error: unknown): boolean => error instanceof McpExecutableRefused && error.code === "mcp-executable-mismatch";
const names = (list: readonly string[]): string => list.map(name => shownServerText(name, 80)).join(", ");

export async function checkMcpServer(workspace: string, entry: ScopedMcpConfig, credentialsHome?: string): Promise<McpCheck> {
  const { id, scope, here } = entry, about = { id, scope }, look = `amc mcp review ${id}`;
  if (here !== "allowed") return { ...about, state: "not-allowed", says: here === "not-yet" ? `is not allowed in this folder yet: ${look}` : `changed since your yes: ${look}` };
  const began = Date.now();
  try {
    const { config } = loadNativeMcpConfiguration(entry.path, entry.sha256, { noFollow: true });
    try { recordNativeMcpPinAudit(workspace, { serverId: id, status: "tools-read", reason: "amc mcp test" }); }
    catch { return { ...about, state: "failed", says: "was not started, because AMC could not write its record (is the vault unlocked? amc vault unlock)." }; }
    const server = await resolveNativeMcpServer(config, { workspace, ...(credentialsHome === undefined ? {} : { credentialsHome }) });
    const catalog = await discoverNativeMcpCatalog(server, workspace), ms = Date.now() - began;
    const difference = config.pin && compareNativeMcpCatalogPins(config.pin.catalog, reviewedMcpCatalogPin(catalog));
    if (difference || catalog.digest !== config.expectedCatalogDigest) {
      const parts = (["added", "changed", "removed"] as const).flatMap(kind => difference?.[kind].length ? [`${kind} ${names(difference[kind])}`] : []);
      return { ...about, state: "changed", ms, says: `changed since your yes: ${parts.join(", ") || "what it says about itself"}. Look again: ${look}` };
    }
    forgetNotStarted(entry.sha256, credentialsHome);
    const tools = catalog.tools.filter(tool => tool.resourceOperation === undefined).length;
    return { ...about, state: "works", tools, ms, says: `works · ${tools} tool${tools === 1 ? "" : "s"} · ${(ms / 1000).toFixed(1)} s` };
  } catch (error) {
    if (wantsSignIn(error, entry.config)) return { ...about, state: "sign-in", says: `wants a sign-in: amc mcp login ${id}` };
    if (mcpFileChanged(error)) return { ...about, state: "changed", says: `changed since your yes: its program file. Look again: ${look}` };
    return { ...about, state: "failed", says: `${entry.transport === "stdio" ? "did not start" : "did not answer"}: ${whyMcpFailed(error)}` };
  }
}
