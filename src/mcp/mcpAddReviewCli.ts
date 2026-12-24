/**
 * The interactive half of `amc mcp add` and `amc mcp review` (mcpReviewSteps.ts does the work): start the server once, show
 * its tools, ask, then sign. The question is answered only by typing `yes`; anything else, end of input or Ctrl-C writes
 * no file (an earlier file for this id stays as it was) and changes no policy.
 */
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import type { LoadedNativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { loadVerifiedToolsConfigSnapshot, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import type { ActionClass } from "../types.js";
import { jsonForTerminal, mcpAddReviewLines, selectMcpTools, shownServerText, type McpAddSelection } from "./mcpAddReview.js";
import { McpExecutableRefused } from "./mcpExecutablePin.js";
import { McpReviewStopped, mcpConfigForEveryFolder, prepareMcpYes, readMcpTools, sameMcpReview, saveMcpYes, standingMcpYes, type McpReviewTarget, type McpToolsRead } from "./mcpReviewSteps.js";
import { writeScopedMcpConfig } from "./mcpScopes.js";
import { nativeMcpFailureDiagnostics, type NativeMcpCatalog } from "./nativeMcpClient.js";
import { nativeMcpAllowsUnchangedSubset } from "./nativeMcpReviewPin.js";

export interface McpAddReviewInput extends McpReviewTarget {
  readonly path: string; readonly actionClass: ActionClass; readonly only: readonly string[] | undefined;
  readonly yes: boolean; readonly json: boolean; readonly allowUnchangedSubset?: boolean;
  /** A look at a file that stands there already (`amc mcp review`), and whether this folder has said yes to it. */
  readonly again?: { readonly file: LoadedNativeMcpConfiguration; readonly allowed: boolean; readonly asSaved: boolean };
}

// Called only before the reviewed file is written, so the path still holds whatever was there before this command.
const unreviewed = (input: McpAddReviewInput) => input.again ? `Nothing was allowed. To try again: amc mcp review ${input.config.server.id}`
  : `Nothing was saved${existsSync(input.path) ? `; ${input.path} is unchanged` : ""}. `
  + `To try again: amc mcp add ${input.config.server.id} --scope ${input.scope}${existsSync(input.path) ? " --force" : ""} ...`;

async function askYes(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const controller = new AbortController();
  rl.on("SIGINT", () => controller.abort());
  try { return (await rl.question(question, { signal: controller.signal })).trim().toLowerCase() === "yes"; }
  catch { return false; } finally { rl.close(); }
}

type StopReview = (message: string, code?: string) => void;

async function discoverMcpReview(input: McpAddReviewInput, say: (line: string) => void, stop: StopReview): Promise<McpToolsRead | null> {
  try {
    return await readMcpTools(input, news => {
      if (news.kind === "unpinned") say(`Warning: ${news.launcher} can fetch or select code at launch. The server executable is not pinned. Evidence session ${news.session}.`);
      else say(`Starting the server once to read its tools, ${news.withKey ? "with the key saved for it" : "without a saved key"}: ${shownServerText(news.place, 512)}`);
    });
  } catch (stopped) {
    if (!(stopped instanceof McpReviewStopped)) throw stopped;
    const error = stopped.cause;
    if (stopped.step === "record") {
      stop(`AMC could not write its record, so it did not start the server (is the vault unlocked? amc vault unlock). ${unreviewed(input)}`, "mcp-add-signing-refused");
      return null;
    }
    if (stopped.step === "unpinned") { stop(stopped.message, "mcp-executable-unpinned"); return null; }
    // Only AMC's own fixed messages are shown; server or network text could carry terminal controls.
    const fixed = error instanceof McpExecutableRefused || error instanceof Error && ["NativeMcpConfigError", "NativeMcpHttpRefused", "NativeMcpProtocolRefused"].includes(error.name);
    const problem = `${fixed ? (error as Error).message : "The server could not be started or did not answer with its tools."} `;
    if (input.again) {
      const last = nativeMcpFailureDiagnostics(error)?.trim().split("\n").at(-1);
      stop(`${problem}${last ? `Its last words: ${shownServerText(last)} ` : ""}${unreviewed(input)}`, "mcp-add-discovery-failed");
      return null;
    }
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

/** All tools, or the named ones. A second look keeps out what the person left out before, and names what is new. */
function chosenTools(input: McpAddReviewInput, catalog: NativeMcpCatalog, say: (line: string) => void): McpAddSelection {
  const { pin, grants } = input.again?.file.config ?? {};
  if (input.only !== undefined || !pin) return selectMcpTools(catalog, input.only);
  const names = catalog.tools.filter(tool => tool.resourceOperation === undefined).map(tool => tool.name), known = new Set(pin.catalog.tools.map(tool => tool.name));
  const added = names.filter(name => !known.has(name));
  if (added.length > 0) say(`New since your last yes: ${added.map(name => shownServerText(name, 80)).join(", ")}.`);
  return selectMcpTools(catalog, names.filter(name => !known.has(name) || grants?.some(grant => grant.name === name)), "you left it out before");
}

export async function reviewAndAllowMcpServer(given: McpAddReviewInput): Promise<void> {
  const input = given.scope === "user" ? { ...given, config: mcpConfigForEveryFolder(given.config, given.workspace, given.again?.file.config.pin?.launch) } : given;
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
  const { catalog } = discovery, { again } = input, id = input.config.server.id;
  // Nothing changed since the yes that the file holds, so this folder can say yes to the same bytes.
  const standing = again?.asSaved && sameMcpReview(again.file, input.config, discovery) ? standingMcpYes(again.file) : null;
  if (standing && again!.allowed) { say(`${id} is allowed in this folder already, and nothing changed since your yes.`); return; }
  let selection;
  try { selection = standing?.selection ?? chosenTools(input, catalog, say); } catch (error) { return stop(`${(error as Error).message} ${unreviewed(input)}`); }
  const actionClass = standing?.actionClass ?? input.actionClass, tools = `${selection.granted.length} tool${selection.granted.length === 1 ? "" : "s"}`;
  if (catalog.protocol.serverInfo) say(`Reported server identity: ${shownServerText(catalog.protocol.serverInfo.name)} ${shownServerText(catalog.protocol.serverInfo.version)}.`);
  for (const line of mcpAddReviewLines(catalog, selection, actionClass)) say(line);
  if (input.allowUnchangedSubset) say("This review allows only unchanged granted tools to mount after catalog drift.");
  if (selection.granted.length === 0) return stop(`No tool can be allowed. ${unreviewed(input)}`);
  say("Chats that are open in this folder cannot go on after this. A new chat starts with the new tools.");
  const allowed = input.yes || await askYes(`Allow ${tools} as ${actionClass}? Type yes to sign, anything else to stop: `);
  if (!allowed) return stop(unreviewed(input));
  let saved: Awaited<ReturnType<typeof saveMcpYes>>;
  const yes = standing ?? prepareMcpYes(input, discovery, selection, actionClass, input.allowUnchangedSubset === true);
  try { saved = await saveMcpYes(input, policy, yes); }
  catch (error) {
    if (!(error instanceof McpReviewStopped)) throw error;
    return stop(`The pinned review or tool policy could not be signed (is the vault unlocked? amc vault unlock). ${unreviewed(input)}`, "mcp-add-signing-refused");
  }
  const { path, sha256, signaturePath, pinState, pinLabel, evidenceSession } = saved;
  const use = `amc agent-loop chat --mcp ${id} --tools workspace --approve-tools ${actionClass}`;
  if (input.json) {
    console.log(jsonForTerminal({ ok: true, id, scope: input.scope, path, sha256, signaturePath, reviewed: true, pinState, pinLabel, evidenceSession,
      allowUnchangedSubset: nativeMcpAllowsUnchangedSubset(yes.config.pin),
      actionClass, catalogDigest: catalog.digest, allowed: selection.granted, notAllowed: selection.skipped, next: use }));
    return;
  }
  say(`Allowed ${tools}. ${standing ? `Signed ${path} for this folder` : `Saved ${path} and signed it`}; added to the signed tool policy.`);
  if (input.scope === "user") say("Allowed in this folder. In another folder AMC asks you once more.");
  say(`Use it: ${use}`);
  say(`MCP ${id} ${pinLabel}.`);
  say(`Review evidence: ${evidenceSession}. After a change of the server: amc mcp review ${id}`);
}
