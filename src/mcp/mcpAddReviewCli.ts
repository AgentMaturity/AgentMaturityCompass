/**
 * The interactive half of `amc mcp add` and `amc mcp review` (mcpReviewSteps.ts does the work): start the server once, show
 * its tools, ask, then sign. The question is answered only by typing `yes`; anything else, end of input or Ctrl-C writes
 * no file (an earlier file for this id stays as it was) and changes no policy.
 */
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import type { LoadedNativeMcpConfiguration, NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { loadVerifiedToolsConfigSnapshot, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import type { ActionClass } from "../types.js";
import { earlierYes, jsonForTerminal, kindsOf, MCP_ADD_DEFAULT_CLASS, mcpAddReviewLines, ownYes, pagesBefore, pagesOf, readsPages, selectMcpTools, shownServerText, toolsIn, withPages, type McpAddSelection } from "./mcpAddReview.js";
import { whyMcpFailed } from "./mcpCheck.js";
import { mcpKindsHere, startingKind, tooFewHere } from "./mcpLook.js";
import { McpReviewStopped, mcpConfigForEveryFolder, nameQuestion, prepareMcpYes, readMcpTools, sameMcpReview, saveMcpYes, signInForMcpTools, standingMcpYes, wantsSignIn, type McpReviewTarget, type McpSignInPerson, type McpToolsRead } from "./mcpReviewSteps.js";
import { mcpKeysOf } from "./mcpRemove.js";
import { MCP_USE_UNREADABLE, mcpInUse, mcpKeptOff, switchMcp } from "./mcpUse.js";
import { writeScopedMcpConfig, type ScopedMcpConfig } from "./mcpScopes.js";
import { changesSinceYes, mcpChangeLines } from "./mcpWords.js";
import { nativeMcpFailureDiagnostics, type NativeMcpCatalog } from "./nativeMcpClient.js";
import { nativeMcpAllowsUnchangedSubset } from "./nativeMcpReviewPin.js";

export interface McpAddReviewInput extends McpReviewTarget {
  readonly path: string; readonly only: readonly string[] | undefined;
  /** The kind that the person typed for every tool. Left out, each tool begins as `startingKind` says (mcpLook.ts). */
  readonly actionClass?: ActionClass;
  /** Also let the AI read the pages that the program offers. Left out, a person is asked, and without a person it stays as it was. */
  readonly pages?: boolean;
  /** The kinds of the person's last yes. A tool keeps its own, except where they type another one now. */
  readonly kinds?: NonNullable<NativeMcpConfiguration["grants"]>;
  readonly yes: boolean; readonly json: boolean; readonly allowUnchangedSubset?: boolean;
  /** A look at a file that stands there already (`amc mcp review`), and whether this folder has said yes to it. */
  readonly again?: { readonly file: LoadedNativeMcpConfiguration; readonly allowed: boolean; readonly asSaved: boolean } & Pick<ScopedMcpConfig, "here" | "signatureValid">;
}

// Called only before the reviewed file is written, so the path still holds whatever was there before this command.
const unreviewed = (input: McpAddReviewInput) => input.again ? `Nothing was allowed. To try again: amc mcp review ${input.config.server.id}`
  : `Nothing was saved${existsSync(input.path) ? `; ${input.path} is unchanged` : ""}. `
  + `To try again: amc mcp add ${input.config.server.id} --scope ${input.scope}${existsSync(input.path) ? " --force" : ""} ...`;

/** Only the word yes is a yes. Asked on the error stream, so an answer in JSON stays readable. */
async function askYes(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const controller = new AbortController();
  rl.on("SIGINT", () => controller.abort());
  try { return (await rl.question(question, { signal: controller.signal })).trim().toLowerCase() === "yes"; }
  catch { return false; } finally { rl.close(); }
}
/** The person's part of a sign-in, in a terminal. */
export const signInAtTerminal = (id: string): McpSignInPerson => ({
  open: url => { console.error(`Open this address in your browser and sign in to ${id}:\n${shownServerText(url, 4096)}\nAMC waits here for up to five minutes. To stop: Ctrl-C.`); },
  mayRegister: host => askYes(nameQuestion(id, host))
});

type StopReview = (message: string, code?: string) => void;
type Discovered = McpToolsRead & { readonly input: McpAddReviewInput };

async function discoverMcpReview(input: McpAddReviewInput, say: (line: string) => void, stop: StopReview): Promise<Discovered | null> {
  const id = input.config.server.id, somebody = process.stdin.isTTY === true && !input.json;
  let stopped: McpReviewStopped;
  try {
    return { input, ...await readMcpTools(input, news => {
      if (news.kind === "unpinned") say(`Warning: ${news.launcher} can fetch or select code at launch. The server executable is not pinned. Evidence session ${news.session}.`);
      else say(`Starting the server once to read its tools, ${news.withKey ? "with the key saved for it" : "without a saved key"}: ${shownServerText(news.place, 512)}`);
    }) };
  } catch (error) { if (!(error instanceof McpReviewStopped)) throw error; stopped = error; }
  if (stopped.step === "unpinned") {
    const { server } = input.config, launcher = server.transport === "streamable-http" ? id : shownServerText(basename(server.command), 80);
    // --yes answers for the tools. That AMC cannot pin what starts needs its own yes, or its own option.
    if (somebody && !input.yes && await askYes(`${launcher} fetches this program again at each start, or picks it then, so AMC cannot tell you when it changes. Type yes to use it all the same: `)) {
      return discoverMcpReview({ ...input, allowUnpinned: true }, say, stop);
    }
    stop(`${stopped.message} ${unreviewed(input)}`, "mcp-executable-unpinned");
    return null;
  }
  if (stopped.step === "start" && wantsSignIn(stopped.cause, input.config)) {
    if (!somebody) { stop(`${id} wants a sign-in, and that needs a person at a terminal. ${unreviewed(input)}`, "mcp-sign-in-needed"); return null; }
    say(`${id} wants a sign-in.`);
    try {
      const { config, ...read } = await signInForMcpTools(input, signInAtTerminal(id));
      say(`You are signed in to ${id}.`);
      return { input: { ...input, config }, ...read };
    } catch (error) {
      if (!(error instanceof McpReviewStopped)) throw error;
      stopped = error;
      if (error.step === "start") { stop(`${whyMcpFailed(error.cause)} ${unreviewed(input)}`, "mcp-sign-in-failed"); return null; }
    }
  }
  if (stopped.step === "record") {
    stop(`AMC could not write its record, so it did not start the server (is the vault unlocked? amc vault unlock). ${unreviewed(input)}`, "mcp-add-signing-refused");
    return null;
  }
  // The program's own last words go to a person, never into an answer that another program reads.
  const said = nativeMcpFailureDiagnostics(stopped.cause) !== undefined;
  const why = input.json && said ? "The server could not be started or did not answer with its tools." : `${said ? "It did not start: " : ""}${whyMcpFailed(stopped.cause)}`;
  if (!input.again && !existsSync(input.path)) {
    // A new id loses nothing by saving the unreviewed file, so nothing is typed twice. An existing file (--force) is kept.
    writeScopedMcpConfig(input.dirs, input.scope, input.config, false);
    stop(`${why} Saved ${input.path} unreviewed, so nothing can use it yet. When it works, allow it: amc mcp review ${id}`, "mcp-add-discovery-failed");
  } else stop(`${why} ${unreviewed(input)}`, "mcp-add-discovery-failed");
  return null;
}

/** A program of the folder that nobody allowed here: the whole start and the names of its keys, before anything runs. */
function mayStart({ again, scope, config, yes }: McpAddReviewInput, say: (line: string) => void): boolean | Promise<boolean> {
  if (!again || ownYes(scope, again)) return true;
  const { server } = config, keys = mcpKeysOf({ config }), whole = (text: string) => shownServerText(text, 4_096);
  say(`${server.id} is saved in this folder, and nobody allowed it here${again.here === "changed" ? " as it stands now" : ""}. This is what AMC would ${server.transport === "streamable-http" ? "call" : "start"}:`);
  if (server.transport === "streamable-http") say(`  Address: ${whole(server.url)}`);
  else for (const [name, text] of [["Program", server.command], ...(server.args ?? []).map((one, at) => [`Argument ${at + 1}`, one === "" ? "(empty)" : one])]) say(`  ${name}: ${whole(text!)}`);
  say(keys.length === 0 ? "It gets no saved key." : `It gets ${keys.length === 1 ? "this saved key" : "these saved keys"} of yours: ${keys.join(", ")}. Something else may use ${keys.length === 1 ? "it" : "them"} too.`);
  return yes || askYes(`${server.transport === "streamable-http" ? "Call" : "Start"} it once to read its tools? Type yes, anything else to stop: `);
}

/** All tools, or the named ones. A second look keeps out what the person left out before, and names what is new. */
function chosenTools(input: McpAddReviewInput, catalog: NativeMcpCatalog, say: (line: string) => void): McpAddSelection {
  const { pin, grants } = earlierYes(input.scope, input.again);
  if (input.only !== undefined || !pin) return selectMcpTools(catalog, input.only);
  const names = catalog.tools.filter(tool => tool.resourceOperation === undefined).map(tool => tool.name), known = new Set(pin.catalog.tools.map(tool => tool.name));
  const added = names.filter(name => !known.has(name));
  if (added.length > 0) say(`New since your last yes: ${added.map(name => shownServerText(name, 80)).join(", ")}.`);
  return selectMcpTools(catalog, names.filter(name => !known.has(name) || grants?.some(grant => grant.name === name)), "you left it out before");
}

export async function reviewAndAllowMcpServer(given: McpAddReviewInput): Promise<void> {
  let input = given.scope === "user" ? { ...given, config: mcpConfigForEveryFolder(given.config, given.workspace, given.again?.file.config.pin?.launch) } : given;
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
  if (!await mayStart(input, say)) return stop(unreviewed(input));
  const discovery = await discoverMcpReview(input, say, stop);
  if (!discovery) return;
  input = discovery.input;
  const { catalog } = discovery, { again } = input, id = input.config.server.id;
  // Nothing changed since the yes that the file holds, so this folder can say yes to the same bytes.
  const standing = again?.asSaved && ownYes(input.scope, again) && sameMcpReview(again.file, input.config, discovery) ? standingMcpYes(again.file) : null;
  if (standing && again!.allowed) { say(`${id} is allowed in this folder already, and nothing changed since your yes.`); return; }
  let selection: McpAddSelection, actionClass = standing?.actionClass ?? input.actionClass ?? MCP_ADD_DEFAULT_CLASS;
  try {
    selection = standing?.selection ?? chosenTools(input, catalog, say);
    const { kinds = [] } = input, begins = startingKind(input.workspace), tools = new Map(catalog.tools.map(tool => [tool.name, tool]));
    const kept = selection.granted.map(tool => ({ ...tool, actionClass: tool.actionClass ?? kinds.find(({ name }) => name === tool.name)?.actionClass ?? input.actionClass ?? begins(tools.get(tool.name)!) }));
    if (!standing) ({ selection, actionClass } = kindsOf({ ...selection, granted: kept }, actionClass));
  } catch (error) { return stop(`${(error as Error).message} ${unreviewed(input)}`); }
  const count = toolsIn(selection), tools = `${count} tool${count === 1 ? "" : "s"}`;
  const changes = changesSinceYes(input.scope, again, catalog);
  if (earlierYes(input.scope, again).pin && !changes) say("Its tools are the same as at your yes.");
  for (const line of changes ? mcpChangeLines(changes) : []) say(line);
  if (catalog.protocol.serverInfo) say(`It calls itself ${shownServerText(catalog.protocol.serverInfo.name)} ${shownServerText(catalog.protocol.serverInfo.version)}.`);
  const used = [...new Set([actionClass, ...selection.granted.flatMap(tool => tool.actionClass ?? [])])];
  const here = mcpKindsHere(input.workspace, used);
  for (const line of mcpAddReviewLines(catalog, selection, actionClass, here)) say(line);
  if (here.some(({ then, people }) => then === "asks" && people > 1) && tooFewHere(input.workspace)) say("You work here alone. At the first such call AMC offers you a paper, and with it your own yes is enough.");
  if (!standing && input.actionClass === undefined) say(`To treat a tool as something else, look at it on the page Tool programs, or read: amc mcp review ${id} --help`);
  if (!standing && pagesOf(catalog) > 0) {
    const before = pagesBefore(input.scope, again), asked = input.pages === undefined && !input.yes && !input.json;
    if (input.pages ?? (asked ? await askYes(`May your AI read the pages that this program offers?${before ? " Until now it may." : ""} Type yes to allow it, or press Enter: `) : before)) selection = withPages(selection, catalog);
  }
  if (pagesOf(catalog) > 0) say(readsPages(selection) ? "Your AI may read its pages after your yes." : "Its pages stay out.");
  if (input.config.server.sampling === true) say("This program may also ask your AI in a terminal chat. AMC shows you each request first.");
  if (input.allowUnchangedSubset) say("When some of its tools change later, AMC goes on with the ones that stayed the same.");
  if (selection.granted.length === 0) return stop(`No tool can be allowed. ${unreviewed(input)}`);
  say("Chats that are open in this folder cannot go on after this. A new chat starts with the new tools.");
  const staysOff = mcpInUse(input.workspace, input.credentialsHome) === "damaged" ? MCP_USE_UNREADABLE : mcpKeptOff(`${input.scope}:${id}`, input.credentialsHome)?.words;
  say(staysOff === undefined ? `After your yes, each new chat in this folder starts ${id}. To stop that: amc mcp off ${id}` : `Your yes does not switch ${id} on. ${staysOff}`);
  const allowed = input.yes || await askYes(`Allow ${tools}${readsPages(selection) ? ", and its pages for reading" : ""}? Type yes to sign, anything else to stop: `);
  if (!allowed) return stop(unreviewed(input));
  let saved: Awaited<ReturnType<typeof saveMcpYes>>;
  const yes = standing ?? prepareMcpYes(input, discovery, selection, actionClass, input.allowUnchangedSubset === true);
  try { saved = await saveMcpYes(input, policy, yes, catalog); }
  catch (error) {
    if (!(error instanceof McpReviewStopped)) throw error;
    return stop(`The pinned review or tool policy could not be signed (is the vault unlocked? amc vault unlock). ${unreviewed(input)}`, "mcp-add-signing-refused");
  }
  const { path, sha256, signaturePath, pinState, pinLabel, evidenceSession } = saved;
  // The yes stands. Whether each new chat starts it is a second thing, and one that can be switched later.
  let off: string | null = null;
  try {
    const name = `${input.scope}:${id}`, before = mcpInUse(input.workspace, input.credentialsHome);
    if (before === "damaged" || before[name] === undefined) switchMcp(input.workspace, name, "on", input.credentialsHome);
  } catch (error) { off = `${id} is allowed, but it is not on. ${error instanceof Error ? error.message : ""}`.trim(); }
  const use = off === null ? "amc chat" : `amc mcp on ${id}`;
  if (input.json) {
    console.log(jsonForTerminal({ ok: true, id, scope: input.scope, path, sha256, signaturePath, reviewed: true, pinState, pinLabel, evidenceSession,
      allowUnchangedSubset: nativeMcpAllowsUnchangedSubset(yes.config.pin),
      actionClass, on: off === null, catalogDigest: catalog.digest, allowed: selection.granted, notAllowed: selection.skipped, next: use }));
    return;
  }
  say(`Allowed ${tools}. ${standing ? `Signed ${path} for this folder` : `Saved ${path} and signed it`}.`);
  if (input.scope === "user") say("Allowed in this folder. In another folder AMC asks you once more.");
  say(off ?? `${id} is on in this folder. Start a chat: ${use}`);
  if (WATCHES[pinState]) say(WATCHES[pinState]);
  say(`After a change of the program, look at it again: amc mcp review ${id}`);
}
/** What AMC can and cannot see of a later change, in words for the person. `pinLabel` says the same for programs. */
const WATCHES: Readonly<Partial<Record<Awaited<ReturnType<typeof saveMcpYes>>["pinState"], string>>> = {
  "binary-pinned": "Before each start AMC checks that this program is still the same.",
  "entry-file-pinned": "Before each start AMC checks that the first file of this program is still the same. It does not see changes in the files that this one loads.",
  "catalog-pinned": "At each start AMC checks that its tools are still the same. It cannot see changes inside the service.",
  "acknowledged-unpinned": "AMC cannot see when this program changes, because its code can be fetched again at each start."
};
