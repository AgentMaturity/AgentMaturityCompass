import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { CredentialsError } from "../credentials/credentialsErrors.js";
import { CredentialVaultLockedError, keyStoreWords } from "../credentials/credentialsVault.js";
import { shownServerText } from "../mcp/mcpAddReview.js";
import { checkMcpServer } from "../mcp/mcpCheck.js";
import { removeMcp } from "../mcp/mcpRemove.js";
import { planMcpSignOut } from "../mcp/mcpSignOut.js";
import { planPlace, signPlace, type PlacePlan } from "../integrations/placeGrant.js";
import { mcpTimingOf, saveMcpTiming } from "../mcp/mcpTiming.js";
import { McpReviewStopped } from "../mcp/mcpReviewSteps.js";
import { findScopedMcp, McpScopeError, scopedMcpDirs, type McpScope, type ScopedMcpConfig } from "../mcp/mcpScopes.js";
import { serverExtras, ServerExtraRefused, takeServerPage, takeServerRequest } from "../mcp/serverExtras.js";
import { mcpInUse, mcpKeptOff, McpUseError, mcpUseName, switchMcp, switchMcpEverywhere } from "../mcp/mcpUse.js";
import { mcpUses, mcpUseWords } from "../mcp/mcpUses.js";
import { changedMeanwhile, StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { sha256Hex } from "../utils/hash.js";
import { getMode } from "../mode/mode.js";
import { agentMarker } from "../vault/operatorContext.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { vaultStatus } from "../vault/vault.js";
import { apiSuccess, pathParam } from "./apiHelpers.js";
import { isOwnerHere } from "./mcpServersRouter.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * What the owner does with one saved tool program in the browser (docs/NATIVE_MCP.md): try it, switch it, remove it. Only at
 * the computer where AMC runs. Each step stands in the signed record with the person's name before it happens, and each
 * names the settings that the person saw, so a program that changed meanwhile is not started or removed by mistake.
 */
export interface McpStepContext extends OwnerRouteContext { readonly roles?: ReadonlySet<string> }

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const tryBody = z.strictObject({ sha256 }), switchBody = z.strictObject({ sha256, to: z.enum(["on", "off", "must", "off-everywhere", "back"]) });
const signOutBody = z.strictObject({ sha256, sure: z.literal(true).optional() });
const place = z.string().min(1).max(200), placeStep = z.union([z.strictObject({ give: z.literal("folder"), place, save: z.boolean() }), z.strictObject({ give: z.literal("web"), place }),
  z.strictObject({ take: z.enum(["folder", "web"]), place })]);
const placeBody = z.strictObject({ step: placeStep }), signBody = z.strictObject({ step: placeStep, digest: sha256, password: z.string().min(1).max(1_024) });
const timingBody = z.strictObject({ sha256, password: z.string().min(1).max(1_024), callSeconds: z.number(), allSeconds: z.number(), loading: z.enum(["always", "when-needed", "by-itself"]) });
const askBody = z.strictObject({ sha256 }), takeBody = z.union([z.strictObject({ sha256, request: z.string().min(1).max(128), given: z.record(z.string().max(128), z.string().max(4_096)) }), z.strictObject({ sha256, page: z.string().min(1).max(2_048) })]);
const removeBody = z.strictObject({ sha256, password: z.string().min(1).max(1_024) });

export const locked = (nothing: string): StepRefusal => new StepRefusal(409, "VAULT_LOCKED", `The vault is locked, so AMC cannot sign its record. ${nothing} Unlock it, then try again.`);

/** The owner at this computer. Everybody else gets the way there, before anything is read. */
export function ownerHere(req: IncomingMessage, context: McpStepContext, where = "Open AMC on the computer where it runs, as its owner. Tool programs start there."): LocalOwner {
  if (!isOwnerHere(req, context.nativeTasks, context.roles)) {
    throw new StepRefusal(403, "OWNER_HERE_ONLY", where);
  }
  return ownerOf(context);
}

/** An AI that started AMC, or a folder in agent mode, has no person to say yes. Only signing out is left to it. */
export function refuseAgents(workspace: string, nothing: string): void {
  if (agentMarker() !== null) throw new StepRefusal(403, "AGENT_PROCESS", `An AI started this AMC, so AMC does not do this for it. ${nothing} Start AMC yourself, in your own terminal, and try again.`);
  if (getMode(workspace) === "agent") throw new StepRefusal(403, "AGENT_PROCESS", `This folder is in agent mode, so nobody can do this here. ${nothing}`);
}

/** The words of the page for what the shared functions refuse. Their own messages name terminal commands and places in the disk. */
export function inPageWords(error: unknown, nothing: string): unknown {
  if (isVaultLockedError(error)) return locked(nothing);
  if (error instanceof ServerExtraRefused) return new StepRefusal(409, "MCP_NOT_ADDED", `${error.message} ${nothing}`);
  if (error instanceof McpUseError && error.code === "OFF_EVERYWHERE") return new StepRefusal(409, "MCP_OFF_EVERYWHERE", `This tool program is off in all your folders. Switch it on under In my folders first. ${nothing}`);
  if (error instanceof McpUseError) return error.code === "NO_RECORD" ? locked(nothing) : new StepRefusal(409, error.code, error.message);
  if (error instanceof CredentialsError || error instanceof CredentialVaultLockedError) return new StepRefusal(409, "MCP_KEY_STORE", keyStoreWords(error));
  if (!(error instanceof McpScopeError)) return error;
  if (error.code === "mcp-scope-missing") return new StepRefusal(404, "MCP_UNKNOWN", `AMC has no tool program with this name any more. ${nothing}`);
  if (error.code === "mcp-record-unchecked") return new StepRefusal(409, "MCP_RECORD", error.message);
  if (error.code === "mcp-scope-untrusted-folder") return new StepRefusal(409, "FOLDER_NOT_TRUSTED", `This computer does not trust this folder yet, and the program belongs to the folder. ${nothing}`);
  return new StepRefusal(409, "MCP_NOT_READABLE", `AMC cannot check the settings of this tool program. ${nothing}`);
}

/** One signed row with the person and the program, never a password, a key or an address. No row, no step. */
export async function recordMcpStep(context: McpStepContext, owner: LocalOwner, nothing: string, step: string, server: string, more: Record<string, unknown> = {}): Promise<void> {
  if (!vaultStatus(context.workspace).unlocked) throw locked(nothing);
  await writeStudioAuditEventAsync({ workspace: context.workspace, auditType: "MCP_SERVER_STEP", severity: "MEDIUM",
    payload: { by: "page", user: owner.userId, username: owner.username, server, step, ...more } });
}

/** The page says "Did not start." above it, so the reason stands alone and begins like a sentence. */
function sentence(says: string): string {
  const why = says.replace(/^did not (?:start|answer): /, "");
  return `${why.charAt(0).toUpperCase()}${why.slice(1)}`;
}

const running = new Set<string>();

async function tryIt(context: McpStepContext, owner: LocalOwner, name: string, entry: ScopedMcpConfig): Promise<unknown> {
  const key = `${context.workspace}\0${name}`;
  if (running.has(key)) throw new StepRefusal(409, "ALREADY_TRYING", "AMC is trying this one already. Wait for the answer.");
  running.add(key);
  try {
    if (entry.here === "allowed") await recordMcpStep(context, owner, "It was not started.", "try", name);
    const { state, says, tools, ms } = await checkMcpServer(context.workspace, entry);
    return { state, ...(tools === undefined ? {} : { tools }), ...(ms === undefined ? {} : { ms }), ...(state === "failed" ? { why: sentence(says) } : {}) };
  } finally { running.delete(key); }
}

const NOT_ADDED = "Nothing was added to your message.";
/** What it offers beside its tools, or the text of one of these for the person's message. Both start the program. */
async function fromProgram<T>(context: McpStepContext, owner: LocalOwner, name: string, entry: ScopedMcpConfig, what: string, read: () => Promise<T>): Promise<T> {
  const key = `${context.workspace}\0${name}`;
  if (entry.here !== "allowed") throw new StepRefusal(409, "MCP_NOT_ALLOWED", `Look at its tools and allow them first. ${NOT_ADDED}`);
  const kept = mcpKeptOff(name);
  if (kept !== null) throw kept.code === "mcp-off-everywhere" ? new StepRefusal(409, "MCP_OFF_EVERYWHERE", `${entry.id} is off in all your folders. Switch it on again first. ${NOT_ADDED}`)
    : new StepRefusal(409, "MCP_USE_UNREADABLE", `AMC cannot read which tool programs are off in all your folders, so ${entry.id} does not start. ${NOT_ADDED} See what to do in a terminal: amc mcp list`);
  if (running.has(key)) throw new StepRefusal(409, "ALREADY_TRYING", "AMC is asking this one already. Wait for the answer.");
  running.add(key);
  try {
    await recordMcpStep(context, owner, NOT_ADDED, what, name);
    return await read();
  } finally { running.delete(key); }
}
async function offersOf(workspace: string, entry: ScopedMcpConfig): Promise<unknown> {
  const { requests, pages, pagesClosed } = await serverExtras(workspace, entry), words = (text = "") => shownServerText(text, 300);
  return { closed: pagesClosed, pages: pages.map(({ uri, name }) => ({ uri, name: words(name) || uri })),
    requests: requests.map(({ name, description, arguments: places }) => ({ name, words: words(description), places: places.map(place => ({ name: place.name, words: words(place.description), required: place.required })) })) };
}

/** The answer went out already. */
const ENDED = Symbol("ended");
const NOTHING = "Nothing was changed.", NOT_REMOVED = "Nothing was removed.";
const SWITCH = { on: "switch on", off: "switch off", must: "need", "off-everywhere": "switch off in all folders", back: "take back that it is off in all folders" } as const;

const inSeconds = ({ callMs, allMs, loading }: ReturnType<typeof mcpTimingOf>) => ({ callSeconds: callMs / 1_000, allSeconds: allMs / 1_000, loading });
/** Other seconds or another way to load the tools: the password, a signed row with both values, and new signatures. */
async function saveTiming(context: McpStepContext, owner: LocalOwner, name: string, entry: ScopedMcpConfig, input: z.infer<typeof timingBody>): Promise<unknown> {
  const { workspace } = context, next = { callMs: Math.round(input.callSeconds * 1_000), allMs: Math.round(input.allSeconds * 1_000), loading: input.loading }, before = mcpTimingOf(entry.config);
  if (entry.here !== "allowed" || entry.config.pin === undefined) throw new StepRefusal(409, "MCP_NOT_ALLOWED", `Look at its tools and allow them first. ${NOTHING}`);
  if (!(next.callMs >= 1_000 && next.callMs <= 300_000)) throw new StepRefusal(400, "MCP_SECONDS", "Seconds for one call: between 1 and 300 seconds.");
  if (!(next.allMs >= next.callMs && next.allMs <= 3_600_000)) throw new StepRefusal(400, "MCP_SECONDS", `Seconds in all: between ${next.callMs / 1_000} and 3,600 seconds.`);
  if (JSON.stringify(next) === JSON.stringify(before)) return { state: "same" };
  try { await owner.confirm(input.password, { about: `tool program ${name}`, nothing: NOTHING }); } finally { input.password = ""; }
  if (context.revalidateAuthority?.() === false) return ENDED;
  const dirs = scopedMcpDirs(workspace), { signatureValid, config: policy } = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  // The password took a moment, so the settings are read once more.
  if (findScopedMcp(workspace, name, dirs).sha256 !== entry.sha256) throw changedMeanwhile("MCP_CHANGED");
  if (!signatureValid || !policy) throw new StepRefusal(409, "MCP_NO_TOOL_LIST", `This folder has no signed list of tools that checks out. ${NOTHING}`);
  await recordMcpStep(context, owner, NOTHING, "change its seconds or its loading", name, { before: inSeconds(before), after: inSeconds(next) });
  try { await saveMcpTiming({ workspace, dirs }, entry, policy, next); }
  catch (error) {
    if (error instanceof McpReviewStopped) throw isVaultLockedError(error.cause) ? locked(NOTHING) : new StepRefusal(409, "MCP_NOT_SIGNED", `AMC could not sign the new settings. ${NOTHING}`);
    throw error;
  }
  return { state: "saved", sha256: findScopedMcp(workspace, name, dirs).sha256 };
}

/** A place for the agents of this folder: what would change, and the same change signed with the owner's password. */
async function placeRoute(pathname: string, req: IncomingMessage, context: McpStepContext): Promise<unknown> {
  const { workspace } = context, owner = ownerHere(req, context, "Open AMC on the computer where it runs, as its owner. Its rules are signed there.");
  const shown = ({ state, digest, diff, tools, gone, still, tried }: PlacePlan) => ({ state, digest, diff, tools, gone, still, tried });
  if (!pathname.endsWith("/sign")) return shown(planPlace(workspace, (await ownerInput(req, context, placeBody, NOTHING)).step));
  const { step, digest, ...secret } = await ownerInput(req, context, signBody, NOTHING);
  refuseAgents(workspace, NOTHING);
  try { await owner.confirm(secret.password, { about: "the places of agents", nothing: NOTHING }); } finally { secret.password = ""; }
  if (!vaultStatus(workspace).unlocked) throw locked(NOTHING);
  // The check answers the request itself when the sign-in ended meanwhile, so nothing may answer after it.
  let ended = false;
  const stillAllowed = () => { if (context.revalidateAuthority?.() === false) { ended = true; throw new Error("The sign-in ended."); } };
  try {
    return shown(await signPlace(workspace, step, digest, async ({ before: _before, after, diff: _diff, digest: was, ...plan }) => {
      await writeStudioAuditEventAsync({ workspace, auditType: "TOOL_PLACE_CHANGED", severity: "HIGH",
        payload: { by: "page", user: owner.userId, username: owner.username, ...step, tools: plan.tools, gone: plan.gone, before: was, after: sha256Hex(after) } });
    }, stillAllowed));
  } catch (error) { if (ended) return ENDED; throw error; }
}

export async function handleMcpServerStepsRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: McpStepContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const { workspace } = context;
  const nameIn = (part: string): string => {
    let given = "";
    try { given = decodeURIComponent(part); } catch { /* no name fits an empty one */ }
    const name = mcpUseName.safeParse(given);
    if (!name.success) throw notUnderstood();
    return name.data;
  };
  /** Who, which program, and the same settings as on the person's screen. */
  const step = async <T extends { sha256: string }>(part: string, schema: z.ZodType<T>, nothing: string, run: (owner: LocalOwner, name: string, entry: ScopedMcpConfig, input: T) => Promise<unknown>): Promise<true> => {
    const name = nameIn(part), owner = ownerHere(req, context), input = await ownerInput(req, context, schema, nothing);
    if (!Object.is(schema, signOutBody)) refuseAgents(workspace, nothing);
    try {
      const entry = findScopedMcp(workspace, name, scopedMcpDirs(workspace));
      if (entry.sha256 !== input.sha256) throw changedMeanwhile("MCP_CHANGED");
      const answer = await run(owner, name, entry, input);
      if (answer !== ENDED && context.revalidateAuthority?.() !== false) apiSuccess(res, answer);
    } catch (error) { throw inPageWords(error, nothing); }
    return true;
  };
  try {
    if ((pathname === "/api/v1/mcp/servers/place" || pathname === "/api/v1/mcp/servers/place/sign") && method === "POST") {
      const answer = await placeRoute(pathname, req, context);
      if (answer !== ENDED && context.revalidateAuthority?.() !== false) apiSuccess(res, answer);
      return true;
    }
    ownerHere(req, context);
    const counting = pathParam(pathname, "/api/v1/mcp/servers/:name/uses");
    if (counting && method === "GET") {
      const name = nameIn(counting.name!);
      try {
        const uses = mcpUses(workspace, name);
        apiSuccess(res, { days: uses.days, ...mcpUseWords(uses) });
      } catch (error) { throw inPageWords(error, "There is nothing to count."); }
      return true;
    }
    const trying = pathParam(pathname, "/api/v1/mcp/servers/:name/try");
    if (trying && method === "POST") return await step(trying.name!, tryBody, "It was not started.", (owner, name, entry) => tryIt(context, owner, name, entry));
    const asking = pathParam(pathname, "/api/v1/mcp/servers/:name/offers");
    if (asking && method === "POST") return await step(asking.name!, askBody, NOT_ADDED, (owner, name, entry) => fromProgram(context, owner, name, entry, "ask what it offers", () => offersOf(workspace, entry)));
    const taking = pathParam(pathname, "/api/v1/mcp/servers/:name/take");
    if (taking && method === "POST") return await step(taking.name!, takeBody, NOT_ADDED, (owner, name, entry, input) => fromProgram(context, owner, name, entry, "page" in input ? "add one of its pages to a message" : "add a prepared request to a message",
      async () => ({ text: await ("page" in input ? takeServerPage(workspace, entry, input.page) : takeServerRequest(workspace, entry, input.request, input.given)) })));
    const switching = pathParam(pathname, "/api/v1/mcp/servers/:name/switch");
    if (switching && method === "POST") return await step(switching.name!, switchBody, NOTHING, async (owner, name, entry, { to }) => {
      if (to === "off-everywhere" || to === "back") {
        if (entry.scope !== "user") throw new StepRefusal(409, "MCP_THIS_FOLDER", "This one belongs to this folder only. Switch it off for new chats instead.");
        if (to === "back" || vaultStatus(workspace).unlocked) await recordMcpStep(context, owner, NOTHING, SWITCH[to], name);
        switchMcpEverywhere(workspace, name, to !== "back");
        const use = mcpInUse(workspace);
        return { use: to !== "back" ? "nowhere" : use === "damaged" ? "unknown" : use[name] ?? "off" };
      }
      if (to !== "off" && entry.here !== "allowed") throw new StepRefusal(409, "MCP_NOT_ALLOWED", "Look at its tools and allow them first. Then you can switch it on.");
      // Off takes something away, so a locked vault does not keep it on. switchMcp says the same.
      if (to !== "off" || vaultStatus(workspace).unlocked) await recordMcpStep(context, owner, NOTHING, SWITCH[to], name);
      switchMcp(workspace, name, to);
      return { use: to };
    });
    const signingOut = pathParam(pathname, "/api/v1/mcp/servers/:name/sign-out");
    if (signingOut && method === "POST") return await step(signingOut.name!, signOutBody, NOTHING, async (owner, name, entry, { sure }) => {
      const signIn = await planMcpSignOut(workspace, entry), others = signIn?.others ?? [];
      if (!signIn) return { state: "not-signed-in", others };
      // Another program loses the sign-in too, so the person hears that first.
      if (others.length > 0 && !sure) return { state: "asks", others };
      // This only takes something away, so a locked vault does not keep the person signed in.
      if (vaultStatus(workspace).unlocked) await recordMcpStep(context, owner, NOTHING, "sign out", name);
      return { state: "signed-out", others, recorded: (await signIn.end()).recorded };
    });
    const timing = pathParam(pathname, "/api/v1/mcp/servers/:name/timing");
    if (timing && method === "POST") return await step(timing.name!, timingBody, NOTHING, (owner, name, entry, input) => saveTiming(context, owner, name, entry, input));
    const removing = pathParam(pathname, "/api/v1/mcp/servers/:name/remove");
    if (removing && method === "POST") return await step(removing.name!, removeBody, NOT_REMOVED, async (owner, name, _entry, input) => {
      try { await owner.confirm(input.password, { about: `tool program ${name}`, nothing: NOT_REMOVED }); } finally { input.password = ""; }
      if (context.revalidateAuthority?.() === false) return ENDED;
      await recordMcpStep(context, owner, NOT_REMOVED, "remove", name);
      const [scope, id] = name.split(":") as [McpScope, string], { keys, signedOut, tools } = await removeMcp(workspace, scope, id);
      return { removed: true, tools, keys, signedOut };
    });
    return false;
  } catch (error) {
    answerRefusal(res, error);
    return true;
  }
}
