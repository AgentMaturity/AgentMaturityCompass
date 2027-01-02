/** What an AI may do in this folder: everybody with an account reads it, and an owner switches a tool on or off after seeing what changes. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { AGENT_MODE_ANSWER, getMode } from "../mode/mode.js";
import { editClosedNames } from "../rules/closedNames.js";
import { closingFirst, editCommandRule, letLookAround } from "../rules/commandRules.js";
import { editCommandServers } from "../rules/commandServers.js";
import { aboutSites, editCommandSites, SET_IDS } from "../rules/commandSites.js";
import { changeOwnYes, letCommandsRun, rulesNow } from "../rules/commandsOn.js";
import { earlierRules, putBack } from "../rules/earlierRules.js";
import { lastWeek, weekOf } from "../rules/lastWeek.js";
import { changeList, ListRefusal } from "../rules/listChange.js";
import { aboutChecks } from "../rules/checkWords.js";
import { aboutNames, editFenceLimits, editKeysInFiles } from "../rules/fenceLimits.js";
import { CHECK_KINDS, editMyChecks, findChecks } from "../rules/myChecks.js";
import { broughtChange, rulesInFile } from "../rules/ruleImport.js";
import { rulesView } from "../rules/listView.js";
import { letPagesOpen } from "../rules/pagesOn.js";
import { editFolders } from "../rules/openFolders.js";
import { keepOwnYes, keptWords } from "../rules/ownYes.js";
import { ruleSentences, sentenceChange } from "../rules/proposalChange.js";
import { editSite, siteName } from "../rules/siteRules.js";
import { limitsUnknown, switchTools } from "../rules/toolSwitch.js";
import { programYesKind } from "../rules/programYes.js";
import { changeTried, siteTried, tryCall } from "../rules/tryCall.js";
import { StepRefusal } from "../studio/localOwner.js";
import type { SigningRequest } from "../studio/studioPassword.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { apiError, apiRequestError, apiSuccess, bodyWithoutQuery } from "./apiHelpers.js";
import { answerRefusal } from "./ownerRoute.js";
import { signedInOwner } from "./rulesRouter.js";

const chosen = { file: z.string().min(1).max(1024), text: z.string().max(1_000_000) }, brought = z.strictObject(chosen);
const checkId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const checks = z.union([z.strictObject({ keep: z.array(z.strictObject({ command: z.string().max(4096), title: z.string().max(1024).optional(), kind: z.enum(CHECK_KINDS).optional(), minutes: z.number().int().min(1).max(10).optional(), fix: z.string().max(4096).optional() })).min(1).max(8), instead: checkId.optional() }),
  z.strictObject({ remove: checkId }), z.strictObject({ before: z.boolean() }), z.strictObject({ tests: z.boolean() }), z.strictObject({ watch: z.strictObject({ name: z.string().max(4096), on: z.boolean() }) })]);
const minutes = z.number().int().min(1).max(10);
const change = z.union([z.strictObject({ checks }), z.strictObject({ keys: z.boolean() }),
  z.strictObject({ limits: z.union([z.strictObject({ home: z.enum(["closed", "open"]) }), z.strictObject({ name: z.string().max(4096), on: z.boolean() }), z.strictObject({ afterWeb: z.strictObject({ asks: z.boolean(), closes: z.boolean() }) }), z.strictObject({ numbers: z.strictObject({ usual: minutes, longest: minutes, programs: z.number().int().min(1).max(4096) }) })]) }), z.strictObject({ names: z.array(z.string().min(1).max(128)).min(1).max(16), on: z.boolean() }),
  z.strictObject({ commands: z.literal(true), ownYes: z.boolean(), ownYesWeb: z.boolean().optional(), looking: z.boolean().optional(), sets: z.array(z.enum(SET_IDS)).max(16).optional() }), z.strictObject({ ownYes: z.enum(["on", "two"]), program: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/) }), z.strictObject({ ownYes: z.enum(["on", "two", "keep"]), for: z.enum(["commands", "web"]).default("commands") }),
  z.strictObject({ rule: z.strictObject({ list: z.enum(["never", "always", "skip", "starts", "exact"]), text: z.string().max(4096), on: z.boolean() }) }), z.strictObject({ looking: z.literal(true) }), z.strictObject({ pages: z.string().max(4096), ownYesWeb: z.boolean(), search: z.literal(true).optional() }),
  z.strictObject({ closed: z.union([z.strictObject({ name: z.string().max(4096), on: z.boolean() }), z.strictObject({ all: z.enum(["usual", "same"]) }), z.strictObject({ commands: z.boolean() })]) }),
  z.strictObject({ site: z.strictObject({ name: z.string().max(4096), on: z.boolean(), for: z.enum(["pages", "search"]) }) }),
  z.strictObject({ reach: z.strictObject({ sets: z.array(z.enum(SET_IDS)).max(16).optional(), name: z.string().max(4096).optional(), on: z.boolean() }) }),
  z.strictObject({ servers: z.strictObject({ on: z.boolean(), port: z.number().int().min(1).max(65_535).optional() }) }),
  z.strictObject({ folder: z.strictObject({ path: z.string().min(1).max(4096), agent: z.string().min(1).max(128), on: z.boolean() }) }),
  z.strictObject({ sentences: z.array(z.strictObject({ id: z.string().regex(/^r_[a-f0-9]{12}$/), sha256: z.string().regex(/^[a-f0-9]{64}$/) })).min(1).max(12) }),
  z.strictObject({ bring: z.strictObject({ ...chosen, rules: z.array(z.string().min(1).max(300)).min(1).max(200) }) }),
  z.strictObject({ back: z.string().regex(/^[a-f0-9]{64}$/) })]);
const tried = z.strictObject({ text: z.string().max(65_536), agentId: z.string().min(1).max(128).optional() });
const body = z.strictObject({ change, lastWeek: z.literal(true).optional(), approve: z.string().regex(/^[a-f0-9]{64}$/).optional(), confirmed: z.array(z.string().max(4096)).max(256).optional(), password: z.string().min(1).max(1024).optional() });

export async function handleAiRulesRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string,
  revalidateAuthority?: () => boolean, browserOwnerId?: string, signing?: SigningRequest): Promise<boolean> {
  if (pathname === "/api/v1/policy/ai-rules" && method === "GET") {
    res.setHeader("cache-control", "no-store");
    try { apiSuccess(res, rulesView(workspace)); }
    catch (error) { apiRequestError(res, error, "AMC could not read the rules here. Run amc verify all to see what is wrong.", 409); }
    return true;
  }
  if (pathname === "/api/v1/policy/ai-rules/earlier" && method === "GET") {
    res.setHeader("cache-control", "no-store");
    try { apiSuccess(res, { lists: earlierRules(workspace) }); }
    catch (error) { apiRequestError(res, error, "AMC could not read the earlier rules. Run amc verify all to see what is wrong.", 409); }
    return true;
  }
  if (pathname === "/api/v1/policy/ai-rules/sentences" && method === "GET") {
    res.setHeader("cache-control", "no-store");
    try { apiSuccess(res, ruleSentences(workspace)); }
    catch (error) { apiRequestError(res, error, "AMC could not read AGENTS.md and CLAUDE.md now. Try again.", 409); }
    return true;
  }
  if (pathname === "/api/v1/policy/ai-rules/checks" && method === "GET") {
    res.setHeader("cache-control", "no-store");
    try { apiSuccess(res, findChecks(workspace)); }
    catch (error) { apiRequestError(res, error, "AMC could not look for the checks of this project now. Try again.", 409); }
    return true;
  }
  if (pathname === "/api/v1/policy/ai-rules/try" && method === "POST") {
    res.setHeader("cache-control", "no-store");
    try { apiSuccess(res, tryCall(workspace, await bodyWithoutQuery(req, tried))); }
    catch (error) { refuse(res, error); }
    return true;
  }
  if (pathname === "/api/v1/policy/ai-rules/bring" && method === "POST") {
    res.setHeader("cache-control", "no-store");
    try { const { file, text } = await bodyWithoutQuery(req, brought); apiSuccess(res, rulesInFile(workspace, file, text)); }
    catch (error) { refuse(res, error); }
    return true;
  }
  if (pathname === "/api/v1/policy/ai-rules" && method === "POST") {
    const owner = signedInOwner(res, revalidateAuthority, browserOwnerId);
    if (owner === null) return true;
    if (getMode(workspace) === "agent") { apiError(res, AGENT_MODE_ANSWER.status, AGENT_MODE_ANSWER.error, AGENT_MODE_ANSWER.code); return true; }
    try {
      const { change: asked, password, lastWeek: week, ...answer } = await bodyWithoutQuery(req, body), input = { workspace, ...owner, ...answer, weekOf: (digest: string) => weekOf(owner.ownerId, digest),
        ...(week ? { lastWeek: (lists: readonly [ToolsConfig, ToolsConfig], digest: string) => lastWeek(workspace, lists, owner.ownerId, digest) } : {}), confirmOwner: () => confirmOwner(signing, owner.ownerId, password, "commands" in asked ? "switch commands on" : "one yes is enough") }, about = (kind: "command" | "file", text: string) => ({ tried: (before: ToolsConfig, after: ToolsConfig) => changeTried(workspace, kind, text, before, after) });
      const result = "names" in asked ? await changeList({ ...input, ...(asked.on ? { tried: (before: ToolsConfig, after: ToolsConfig) => limitsUnknown(workspace, before, after) } : {}), edit: switchTools(workspace, asked.names, asked.on) })
        : "rule" in asked ? await changeList({ ...input, ...(asked.rule.on ? about("command", asked.rule.text.trim()) : {}), edit: asked.rule.list === "skip" && asked.rule.on ? closingFirst(workspace, editCommandRule(workspace, asked.rule)) : editCommandRule(workspace, asked.rule) })
        : "looking" in asked && !("commands" in asked) ? await changeList({ ...input, edit: closingFirst(workspace, letLookAround(workspace)) })
        : "closed" in asked ? await changeList({ ...input, ...("name" in asked.closed ? about("file", asked.closed.name.trim()) : {}), edit: editClosedNames(workspace, asked.closed) })
        : "site" in asked ? await changeList({ ...input, ...(asked.site.on && asked.site.for === "pages" ? { tried: (_before: ToolsConfig, after: ToolsConfig) => siteTried(workspace, siteName(asked.site.name), after) } : {}), edit: editSite(workspace, asked.site) })
        : "reach" in asked ? await changeList({ ...input, tried: aboutSites, edit: editCommandSites(workspace, { ...asked.reach, names: asked.reach.name === undefined ? [] : [asked.reach.name] }) })
        : "servers" in asked ? await changeList({ ...input, edit: editCommandServers(workspace, asked.servers) })
        : "folder" in asked ? await changeList({ ...input, edit: editFolders(workspace, asked.folder) })
        : "checks" in asked ? await changeList({ ...input, tried: aboutChecks, edit: editMyChecks(workspace, asked.checks) })
        : "limits" in asked ? await changeList({ ...input, ...("name" in asked.limits && asked.limits.on ? { tried: aboutNames } : {}), edit: editFenceLimits(workspace, asked.limits) })
        : "keys" in asked ? await changeList({ ...input, edit: editKeysInFiles(asked.keys) })
        : "sentences" in asked ? await changeList({ ...input, ...sentenceChange(workspace, asked.sentences) })
        : "bring" in asked ? await changeList({ ...input, ...broughtChange(workspace, [rulesInFile(workspace, asked.bring.file, asked.bring.text)], asked.bring.rules) })
        : "pages" in asked ? await letPagesOpen({ ...input, search: asked.search === true }, asked.pages, asked.ownYesWeb)
        : "back" in asked ? await changeList({ ...input, edit: putBack(workspace, asked.back) })
        : "commands" in asked ? await letCommandsRun(input, [...(asked.ownYes ? ["commands"] as const : []), ...(asked.ownYesWeb ? ["web"] as const : [])], asked.sets, asked.looking ? letLookAround(workspace, true, asked.ownYes) : undefined)
          : "program" in asked ? await changeOwnYes(input, programYesKind(workspace, asked.program), asked.ownYes === "on")
          : asked.ownYes !== "keep" ? await changeOwnYes(input, asked.for, asked.ownYes === "on")
            : { signed: true, words: [keptWords(asked.for)], weaker: [], also: [], eventId: keepOwnYes(input, rulesNow(workspace), asked.for) };
      apiSuccess(res, result, result.signed ? 201 : 200);
    } catch (error) { refuse(res, error); }
    return true;
  }
  return false;
}

/** The password of the owner who signed in, once more. An open page alone does not make one yes enough. */
async function confirmOwner(signing: SigningRequest | undefined, ownerId: string, password: string | undefined, about: string): Promise<void> {
  const nothing = "Nothing was signed.";
  const { localOwner } = await import("../studio/studioEsignRoutes.js"), owner = signing === undefined ? null : localOwner(signing);
  if (owner === null || owner.userId !== ownerId) throw new StepRefusal(403, "ACCOUNT_NEEDED", `Sign in as an owner of this workspace with a password first. ${nothing}`);
  if (password === undefined) throw new StepRefusal(403, "PASSWORD_WRONG", `Type your password to sign this. ${nothing}`);
  await owner.confirm(password, { about, nothing });
}

function refuse(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return;
  if (error instanceof StepRefusal) return answerRefusal(res, error);
  if (error instanceof ListRefusal) apiError(res, 409, error.message, error.code);
  else if (isVaultLockedError(error)) apiError(res, 423, "The vault is locked. Unlock it, then try again.", "VAULT_LOCKED");
  else apiRequestError(res, error, "AMC could not change the rules, and nothing changed. Try again.", 409);
}
