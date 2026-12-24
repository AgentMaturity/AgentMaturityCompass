import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { credentialRef } from "../credentials/credentialRef.js";
import { keyStoreWords } from "../credentials/credentialsVault.js";
import { CredentialsError, ShadowedWriteError } from "../credentials/credentialsErrors.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { toolNamesTaken } from "../importers/bringMcp.js";
import { shownServerText } from "../mcp/mcpAddReview.js";
import { whyMcpFailed } from "../mcp/mcpCheck.js";
import { McpExecutableRefused } from "../mcp/mcpExecutablePin.js";
import { keepLook, mcpFormsFrom, mcpKeyStore, NAME_TAKEN, planNewMcp, planSavedMcp, planShown, seeLook, takeLook, toolsShown, yesFor, type McpLook } from "../mcp/mcpLook.js";
import { McpReviewStopped, readMcpTools, saveMcpYes, wantsSignIn } from "../mcp/mcpReviewSteps.js";
import { findScopedMcp } from "../mcp/mcpScopes.js";
import { mcpInUse, mcpUseName, McpUseError, switchMcp } from "../mcp/mcpUse.js";
import { NativeMcpConfigError } from "../setup/nativeMcpConfig.js";
import { admitFolderContent } from "../security/workspaceTrust.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { apiSuccess } from "./apiHelpers.js";
import { inPageWords, locked, ownerHere, recordMcpStep, type McpStepContext } from "./mcpServerStepsRouter.js";
import { answerRefusal, ownerInput } from "./ownerRoute.js";

/**
 * Adding a tool program on the page, and looking at the tools of a saved one (docs/NATIVE_MCP.md). `plan` starts nothing and
 * gives back the whole start with a random word. `look` takes the word and the owner's password, and starts exactly that,
 * once. `allow` takes the next word and the ticks. Only the owner at the computer where AMC runs.
 */
const word = z.string().min(20).max(64), keyName = z.string().min(1).max(128), given = z.string().min(1).max(200), scope = z.enum(["user", "project"]), keys = z.array(keyName).max(32);
const place = z.string().min(1).max(4_096);
const planBody = z.union([
  z.strictObject({ name: given, scope, keys, url: place }),
  z.strictObject({ name: given, scope, keys, command: place, args: z.array(z.string().max(4_096)).max(255), notAKey: z.boolean().optional() }),
  z.strictObject({ saved: mcpUseName, sha256: z.string().regex(/^[a-f0-9]{64}$/) })
]);
const textBody = z.strictObject({ text: z.string().min(1).max(200_000) });
const keyBody = z.strictObject({ word, name: keyName, value: z.string().min(1).max(16_384), bearer: z.boolean().optional() });
const lookBody = z.strictObject({ word, password: z.string().min(1).max(1_024), unpinned: z.literal(true).optional() });
const allowBody = z.strictObject({ word, seen: z.string().min(1).max(128), tools: z.array(z.strictObject({ name: z.string().min(1).max(256), kind: z.enum(ACTION_CLASSES as [ActionClass, ...ActionClass[]]), sure: z.boolean().optional() })).max(1_000) });

const NOT_SAVED = "Nothing was saved.", NOT_STARTED = "It was not started.", NO_KEY = "The key was not saved.";
const nameOf = ({ target }: McpLook): string => `${target.scope}:${target.config.server.id}`;

/** The signed list of tools of this folder. Without a good one no yes could be kept, so it is looked at before anything starts. */
function toolList(workspace: string): ToolsConfig {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  if (signatureValid && config) return config;
  throw new StepRefusal(409, "MCP_NO_TOOL_LIST", "This folder has no signed list of tools that checks out, so no tool can be added to it. Set up this folder for agents first, or ask who changed the list.");
}
/** Still the same as when the person began: a new name that nobody took, or a saved program that nobody changed. */
function assertSameAsBefore({ target, again }: McpLook): void {
  if (!again) { if (toolNamesTaken(target.dirs).has(target.config.server.id)) throw new StepRefusal(409, "MCP_NAME_TAKEN", NAME_TAKEN); }
  else if (findScopedMcp(target.workspace, again.name, target.dirs).sha256 !== again.file.sha256) throw changedMeanwhile("MCP_CHANGED");
}

async function saveKey(context: McpStepContext, owner: LocalOwner, input: z.infer<typeof keyBody>): Promise<unknown> {
  const { workspace } = context, look = seeLook(input.word, owner.userId, workspace), key = look.keys.find(({ name }) => name === input.name), { server } = look.target.config;
  if (!key) throw new StepRefusal(400, "INPUT_INVALID", `This tool program has no key with this name. ${NO_KEY}`);
  const typed = input.value.trim(), value = input.bearer === true && server.transport === "streamable-http" && !/^bearer\s/i.test(typed) ? `Bearer ${typed}` : typed;
  if (typed === "" || /[\x00-\x1f\x7f]/.test(typed)) throw new StepRefusal(409, "MCP_KEY_FORM", `A key is one line without breaks. ${NO_KEY}`);
  try {
    const store = mcpKeyStore(workspace), ref = credentialRef(key.ref);
    try {
      // The name of a new program's key belongs to that program alone. A saved one may share its key with something else.
      if (look.again && store.describe(ref).configured) throw new StepRefusal(409, "MCP_KEY_THERE", `AMC has a key with this name already, and something else may use it. ${NO_KEY}`);
      await recordMcpStep(context, owner, NO_KEY, "save a key", nameOf(look), { key: key.ref });
      await store.set(ref, value);
    } finally { await store.close(); }
  } catch (error) {
    if (error instanceof ShadowedWriteError) throw new StepRefusal(409, "MCP_KEY_ELSEWHERE", `This key comes from the environment that AMC was started with, so it cannot be changed here. ${NO_KEY}`);
    if (error instanceof CredentialsError || (error instanceof Error && error.name.startsWith("Credential"))) throw new StepRefusal(409, "MCP_KEY_STORE", keyStoreWords(error));
    throw error;
  }
  return { saved: true };
}

/** Why a look brought no tools, for a person: AMC's own sentence, or the last words of the program with every hidden sign visible. */
function whyNot(error: unknown): string {
  if (error instanceof McpExecutableRefused) return "AMC could not read the program or its start file. Check the place that you wrote.";
  if (error instanceof NativeMcpConfigError && error.code === "mcp-credential-unavailable") return "AMC could not read a key that is saved for it. Is the vault open?";
  const said = whyMcpFailed(error);
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}`;
}

async function look(context: McpStepContext, owner: LocalOwner, input: z.infer<typeof lookBody>): Promise<unknown> {
  const { workspace } = context, first = seeLook(input.word, owner.userId, workspace), { id } = first.target.config.server;
  toolList(workspace);
  const missing = (await planShown(first)).keys.find(({ saved }) => !saved);
  if (missing) throw new StepRefusal(409, "MCP_KEY_MISSING", `Write the key ${shownServerText(missing.name, 80)} first. ${NOT_STARTED}`);
  try { await owner.confirm(input.password, { about: `tool program ${id}`, nothing: NOT_STARTED }); } finally { input.password = ""; }
  if (context.revalidateAuthority?.() === false) return null;
  const kept = takeLook(input.word, owner.userId, workspace);
  assertSameAsBefore(kept);
  await recordMcpStep(context, owner, NOT_STARTED, "look at its tools", nameOf(kept));
  const target = { ...kept.target, ...(input.unpinned ? { allowUnpinned: true } : {}) };
  try {
    const next = { ...kept, target, read: await readMcpTools(target, () => {}) };
    return { state: "tools", name: nameOf(next), word: keepLook(owner.userId, next), ...toolsShown(next) };
  } catch (error) {
    if (!(error instanceof McpReviewStopped)) throw error;
    if (error.step === "record") throw locked(NOT_STARTED);
    if (error.step === "unpinned") return { state: "unpinned", word: keepLook(owner.userId, kept) };
    if (wantsSignIn(error.cause, target.config)) return { state: "sign-in", word: keepLook(owner.userId, kept) };
    return { state: "failed", why: whyNot(error.cause) };
  }
}

async function allow(context: McpStepContext, owner: LocalOwner, input: z.infer<typeof allowBody>): Promise<unknown> {
  const { workspace } = context, name = nameOf(seeLook(input.word, owner.userId, workspace));
  const yes = yesFor(seeLook(input.word, owner.userId, workspace), input.seen, input.tools), policy = toolList(workspace);
  const kept = takeLook(input.word, owner.userId, workspace), tools = yes.config.grants ?? [];
  assertSameAsBefore(kept);
  try {
    await recordMcpStep(context, owner, NOT_SAVED, "allow", name, { tools: tools.map(({ name: tool, actionClass }) => `${tool}: ${actionClass}`) });
    await saveMcpYes(kept.target, policy, yes);
  } catch (error) {
    if (isVaultLockedError(error) || (error instanceof McpReviewStopped && isVaultLockedError(error.cause))) throw locked(NOT_SAVED);
    if (error instanceof McpReviewStopped) throw new StepRefusal(409, "MCP_NOT_SIGNED", `AMC could not sign the new list of tools. ${NOT_SAVED} Start again.`);
    throw error;
  }
  // The yes stands. Whether each new chat starts it is a second thing, and one that can be switched later.
  try {
    const before = mcpInUse(workspace);
    if (before !== "damaged" && before[name] === undefined) switchMcp(workspace, name, "on");
    return { name, tools: tools.length, on: before !== "damaged" };
  } catch (error) { if (error instanceof McpUseError) return { name, tools: tools.length, on: false }; throw error; }
}

export async function handleMcpServerAddRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: McpStepContext): Promise<boolean> {
  if (method !== "POST") return false;
  const step = async <T>(schema: z.ZodType<T>, nothing: string, run: (owner: LocalOwner, input: T) => unknown): Promise<true> => {
    res.setHeader("cache-control", "no-store");
    try {
      const owner = ownerHere(req, context), input = await ownerInput(req, context, schema, nothing);
      try {
        const answer = await run(owner, input);
        if (context.revalidateAuthority?.() !== false) apiSuccess(res, answer);
      } catch (error) { throw inPageWords(error, nothing); }
      // Nothing that was typed stays in memory longer than its step.
      finally { for (const field of ["value", "text", "password"]) if (Object.hasOwn(input as object, field)) (input as Record<string, unknown>)[field] = ""; }
    } catch (error) { answerRefusal(res, error); }
    return true;
  };
  switch (pathname) {
    case "/api/v1/mcp/servers/text": return step(textBody, NOT_SAVED, (_owner, { text }) => ({ programs: mcpFormsFrom(text) }));
    case "/api/v1/mcp/servers/plan": return step(planBody, NOT_SAVED, async (owner, input) => {
      const { workspace } = context;
      if (!("saved" in input)) {
        if (input.scope === "project" && !admitFolderContent(workspace).loaded) throw new StepRefusal(409, "FOLDER_NOT_TRUSTED", "This computer does not trust this folder yet, so the folder cannot have tool programs of its own. Choose Only for me.");
        const { look: planned, notes } = planNewMcp(workspace, input);
        return { word: keepLook(owner.userId, planned), notes, ...await planShown(planned) };
      }
      const { sha256, ...saved } = planSavedMcp(workspace, input.saved);
      if (sha256 !== input.sha256) throw changedMeanwhile("MCP_CHANGED");
      return { word: keepLook(owner.userId, saved), notes: [], ...await planShown(saved) };
    });
    case "/api/v1/mcp/servers/key": return step(keyBody, NO_KEY, (owner, input) => saveKey(context, owner, input));
    case "/api/v1/mcp/servers/look": return step(lookBody, NOT_STARTED, (owner, input) => look(context, owner, input));
    case "/api/v1/mcp/servers/allow": return step(allowBody, NOT_SAVED, (owner, input) => allow(context, owner, input));
    default: return false;
  }
}
