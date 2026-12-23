/**
 * The interactive half of `amc mcp add` (mcpAddReview.ts says what is decided and why): start the server once, show its
 * tools, ask, then sign. The question is answered only by typing `yes`; anything else, end of input or Ctrl-C writes
 * no file (an earlier file for this id stays as it was) and changes no policy. The allowlist is signed first, so a refusal there (a locked vault, an
 * unsigned tools.yaml) leaves nothing half-allowed.
 */
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { loadNativeMcpConfiguration, nextProjectMcpReviewGeneration, recordMcpBindingSeen, recordProjectMcpReview, resolveNativeMcpServer, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { allowlistWithMcpGrants, jsonForTerminal, mcpAddReviewLines, reviewedMcpConfig, selectMcpTools, shownServerText, type McpAddSelection } from "./mcpAddReview.js";
import { writeScopedMcpConfig, type McpScope, type McpScopeDirs } from "./mcpScopes.js";
import { discoverNativeMcpCatalog, type NativeMcpCatalog } from "./nativeMcpClient.js";
import { McpExecutableRefused, reviewMcpExecutable, type McpExecutablePin } from "./mcpExecutablePin.js";
import { nativeMcpLaunchInput } from "./nativeMcpStdioLaunch.js";
import { bindMcpReview, nativeMcpAllowsUnchangedSubset, nativeMcpPinLabel, nativeMcpPinState, reviewedMcpCatalogPin } from "./nativeMcpReviewPin.js";
import { recordNativeMcpPinAudit } from "./nativeMcpAudit.js";

export interface McpAddReviewInput {
  readonly workspace: string; readonly dirs: McpScopeDirs; readonly scope: McpScope; readonly config: NativeMcpConfiguration;
  readonly path: string; readonly actionClass: ActionClass; readonly only: readonly string[] | undefined;
  readonly yes: boolean; readonly json: boolean; readonly allowUnpinned?: boolean; readonly allowUnchangedSubset?: boolean; readonly credentialsHome?: string;
}

// Called only before the reviewed file is written, so the path still holds whatever was there before this command.
const unreviewed = (input: McpAddReviewInput) => `Nothing was saved${existsSync(input.path) ? `; ${input.path} is unchanged` : ""}. `
  + `To try again: amc mcp add ${input.config.server.id} --scope ${input.scope}${existsSync(input.path) ? " --force" : ""} ...`;

async function askYes(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const controller = new AbortController();
  rl.on("SIGINT", () => controller.abort());
  try { return (await rl.question(question, { signal: controller.signal })).trim().toLowerCase() === "yes"; }
  catch { return false; } finally { rl.close(); }
}

type StopReview = (message: string, code?: string) => void;

async function discoverMcpReview(input: McpAddReviewInput, say: (line: string) => void, stop: StopReview):
  Promise<{ catalog: NativeMcpCatalog; launch: McpExecutablePin | undefined } | null> {
  let launch: McpExecutablePin | undefined;
  try {
    const server = await resolveNativeMcpServer(input.config, { workspace: input.workspace, ...(input.credentialsHome === undefined ? {} : { credentialsHome: input.credentialsHome }) });
    if (server.transport !== "streamable-http") {
      launch = reviewMcpExecutable(nativeMcpLaunchInput(server, input.workspace), input.allowUnpinned === true);
      bindMcpReview(server, { launch });
      if (launch.kind === "acknowledged-unpinned") {
        const session = recordNativeMcpPinAudit(input.workspace, { serverId: server.id, status: "acknowledged-unpinned", reason: launch.launcher });
        say(`Warning: ${launch.launcher} can fetch or select code at launch. The server executable is not pinned. Evidence session ${session}.`);
      }
    }
    // The person has not seen the tools yet, so the record says that the server was started and whether it got the saved key.
    const key = (server.transport === "streamable-http" ? server.headers : server.env) === undefined ? "without a saved key" : "with the key saved for it";
    try { recordNativeMcpPinAudit(input.workspace, { serverId: server.id, status: "tools-read", reason: key }); } catch {
      stop(`AMC could not write its record, so it did not start the server (is the vault unlocked? amc vault unlock). ${unreviewed(input)}`, "mcp-add-signing-refused");
      return null;
    }
    say(`Starting the server once to read its tools, ${key}: ${shownServerText(server.transport === "streamable-http" ? server.url : server.command, 512)}`);
    return { catalog: await discoverNativeMcpCatalog(server, input.workspace), launch };
  } catch (error) {
    if (error instanceof McpExecutableRefused && error.code === "mcp-executable-unpinned") {
      stop(error.message, error.code);
      return null;
    }
    // Only AMC's own fixed messages are shown; server or network text could carry terminal controls.
    const fixed = error instanceof McpExecutableRefused || error instanceof Error && ["NativeMcpConfigError", "NativeMcpHttpRefused", "NativeMcpProtocolRefused"].includes(error.name);
    const problem = `${fixed ? (error as Error).message : "The server could not be started or did not answer with its tools."} `;
    const details = `amc agent-loop mcp-catalog --config ${input.path} --diagnostics (an OAuth server first needs --authorize there)`;
    // A new id loses nothing by saving the unreviewed file, and the diagnostics and OAuth sign-in need it. An existing file
    // (--force) is kept: the person may still rely on it.
    if (existsSync(input.path)) {
      stop(`${problem}${unreviewed(input)} To look closer, save the new settings unreviewed in its place (amc mcp add ${input.config.server.id} `
        + `--scope ${input.scope} --force --json ...), then run ${details}.`, "mcp-add-discovery-failed");
      return null;
    }
    writeScopedMcpConfig(input.dirs, input.scope, input.config, false);
    stop(`${problem}Saved ${input.path} unreviewed, so nothing can use it yet. Details: ${details}; then run amc mcp add `
      + `${input.config.server.id} --scope ${input.scope} --force ... again.`, "mcp-add-discovery-failed");
    return null;
  }
}

async function prepareMcpReview(input: McpAddReviewInput, reviewed: NativeMcpConfiguration, policy: ToolsConfig, selection: McpAddSelection, stop: StopReview) {
  try {
    const checked = writeScopedMcpConfig(input.dirs, input.scope, reviewed, true, true);
    const signature = await prepareFileSignatureWithAuditor(input.workspace, checked.path, Buffer.from(`${JSON.stringify(reviewed, null, 2)}\n`), "BUNDLE");
    const tools = await prepareToolsConfigPair(input.workspace, Buffer.from(allowlistWithMcpGrants(policy, reviewed, selection, input.actionClass, checked.sha256)));
    signature.assertCurrent();
    tools.publish();
    return signature;
  } catch {
    stop(`The pinned review or tool policy could not be signed (is the vault unlocked? amc vault unlock). ${unreviewed(input)}`, "mcp-add-signing-refused");
    return null;
  }
}

function publishMcpReview(input: McpAddReviewInput, reviewed: NativeMcpConfiguration, signatureBytes: string) {
  const written = writeScopedMcpConfig(input.dirs, input.scope, reviewed, true);
  const signaturePath = `${written.path}.sig`;
  writeFileAtomic(signaturePath, signatureBytes, 0o600);
  const loaded = loadNativeMcpConfiguration(written.path, written.sha256, { noFollow: true });
  recordMcpBindingSeen(loaded);
  if (input.scope === "project") recordProjectMcpReview(input.workspace, loaded);
  const pinState = nativeMcpPinState(reviewed);
  const pinLabel = nativeMcpPinLabel(pinState);
  const evidenceSession = recordNativeMcpPinAudit(input.workspace, {
    serverId: input.config.server.id, configDigest: written.sha256, status: "created", pinLabel,
  });
  if (pinState === "acknowledged-unpinned") recordNativeMcpPinAudit(input.workspace, {
    serverId: input.config.server.id, configDigest: written.sha256, status: pinState, pinLabel,
  });
  return { written, signaturePath, pinState, pinLabel, evidenceSession };
}

export async function reviewAndAllowMcpServer(input: McpAddReviewInput): Promise<void> {
  const say = (line: string) => { if (input.json) process.stderr.write(`${line}\n`); else console.log(line); };
  const stop = (message: string, code = "mcp-add-not-allowed") => {
    if (input.json) console.log(JSON.stringify({ ok: false, code, message, path: input.path, reviewed: false }, null, 2)); else console.error(message);
    process.exitCode = 1;
  };
  const snapshot = loadVerifiedToolsConfigSnapshot(input.workspace, undefined, { contained: true }), policy = snapshot.config;
  // The allowlist is per folder. New review pins also bind to the workspace signing authority.
  if (!existsSync(toolsConfigPath(input.workspace))) return stop(`This folder has no AMC tool policy (.amc/tools.yaml); run amc init --coding first. ${unreviewed(input)}`);
  if (!snapshot.signatureValid || !policy) {
    return stop(`This folder's tool policy (.amc/tools.yaml) does not verify (${snapshot.reason ?? "unknown reason"}), so no tool can be added to it. ${unreviewed(input)}`);
  }
  const discovery = await discoverMcpReview(input, say, stop);
  if (!discovery) return;
  const { catalog, launch } = discovery;
  let selection;
  try { selection = selectMcpTools(catalog, input.only); } catch (error) { return stop(`${(error as Error).message} ${unreviewed(input)}`); }
  if (catalog.protocol.serverInfo) say(`Reported server identity: ${shownServerText(catalog.protocol.serverInfo.name)} ${shownServerText(catalog.protocol.serverInfo.version)}.`);
  for (const line of mcpAddReviewLines(catalog, selection, input.actionClass)) say(line);
  if (input.allowUnchangedSubset) say("This review allows only unchanged granted tools to mount after catalog drift.");
  if (selection.granted.length === 0) return stop(`No tool can be allowed. ${unreviewed(input)}`);
  const allowed = input.yes || await askYes(`Allow ${selection.granted.length} tool${selection.granted.length === 1 ? "" : "s"} as ${input.actionClass}? Type yes to sign, anything else to stop: `);
  if (!allowed) return stop(`${unreviewed(input)}`);
  const reviewed = { ...reviewedMcpConfig(input.config, catalog, selection, input.actionClass),
    ...(input.scope === "project" ? { reviewGeneration: nextProjectMcpReviewGeneration(input.workspace, input.config.server.id) } : {}),
    pin: { catalog: reviewedMcpCatalogPin(catalog), ...(launch ? { launch } : {}),
      ...(input.allowUnchangedSubset ? { allowUnchangedSubset: true } : {}) } };
  const signature = await prepareMcpReview(input, reviewed, policy, selection, stop);
  if (!signature) return;
  const { written, signaturePath, pinState, pinLabel, evidenceSession } = publishMcpReview(input, reviewed, signature.signatureBytes);
  const use = `amc agent-loop chat --mcp ${input.config.server.id} --tools workspace --approve-tools ${input.actionClass}`;
  if (input.json) {
    console.log(jsonForTerminal({ ok: true, id: input.config.server.id, scope: input.scope, path: written.path, sha256: written.sha256, signaturePath, reviewed: true, pinState, pinLabel, evidenceSession,
      allowUnchangedSubset: nativeMcpAllowsUnchangedSubset(reviewed.pin),
      actionClass: input.actionClass, catalogDigest: catalog.digest, allowed: selection.granted, notAllowed: selection.skipped, next: use }));
    return;
  }
  say(`Allowed ${selection.granted.length} tool${selection.granted.length === 1 ? "" : "s"}. Saved ${written.path}${signaturePath ? " and signed it" : ""}; added to the signed tool policy.`);
  if (input.scope === "user") say("This folder signed the review. Use project-scope reviews for folders with different signing keys.");
  say(`Use it: ${use}`);
  say(`MCP ${input.config.server.id} ${pinLabel}.`);
  say(`Review evidence: ${evidenceSession}. Re-run amc mcp add with --force after a server change.`);
}
