/**
 * This computer and its people. The way out through the network of a company (docs/COMPANY_NETWORK.md), and who gets in
 * from another computer (docs/PAIRING.md): only the owner who signed in at this computer reads and changes them, and "Try it"
 * saves nothing. The own password: everybody changes theirs. The rules for signing in: an owner. The rules of the organisation: everybody reads them.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { respondUsersMutationError } from "../auth/authApi.js";
import { changeOwnPassword, ownPasswordSchema } from "../auth/ownPassword.js";
import { changeEnd, changeLent, endsSchema, lendSchema } from "../auth/accountTimes.js";
import { changeSignInRules, readSignInRules, signInRulesSchema } from "../auth/signInRules.js";
import { correctSignatureName, signatureNameSchema } from "../auth/signatureName.js";
import { secondStepOffSchema, secondStepSchema, startSecondStep, takeSecondStepOff } from "../auth/secondStep.js";
import { PasswordRefusedError } from "../auth/passwordFromOwner.js";
import { OWNER_FOR_PEOPLE_PATHS, SECOND_STEP_PATH, SIGNATURE_NAME_PATH } from "../studio/nativeAdmission.js";
import { AI_COMPANY_IDS, aiCompany, type AiCompanyId } from "../llm/aiCompanies.js";
import { loadIntegrationsConfig } from "../integrations/integrationStore.js";
import { hostOf, isHere } from "../leaves/leaves.js";
import { trustThisComputer } from "../net/certificates.js";
import { readCompanyNetwork, shownProxy } from "../net/companyNetwork.js";
import { macNetwork } from "../net/macNetwork.js";
import { certificateNames, nameSavedCertificate, readSavedNetwork, saveNetwork, shellNetwork, typedCertificates, typedDirect, typedProxy, withSavedNetwork } from "../net/networkFile.js";
import { tryWayOut } from "../net/tryWayOut.js";
import { checkedDraft, draftInput, DraftRefusal, draftStart, openedDraft, openInput } from "../managed/draftPolicy.js";
import { organisationView } from "../managed/organisationView.js";
import { checkDevices, otherDevices, saveDevices } from "../pairing/otherDevices.js";
import { aiRoute } from "../residency/allowedAis.js";
import { portOf } from "../residency/destinationMatch.js";
import { SettingsError } from "../settings/settingsStore.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";
import { StepRefusal } from "../studio/localOwner.js";

const fields = { proxy: z.string().max(512), direct: z.string().max(20_000), certificate: z.string().max(1_048_576).nullable().optional() };
const saved = z.strictObject({ ...fields, seen: z.string().regex(/^[a-f0-9]{64}$/).nullable() });
const tried = z.union([z.strictObject({ ai: z.enum(AI_COMPANY_IDS) }), z.strictObject({ ai: z.enum(AI_COMPANY_IDS), ...fields })]);
const devices = z.strictObject({ networks: z.array(z.string().max(64)).max(32), port: z.number(), seen: saved.shape.seen, password: z.string().min(1).max(1024) });
const isCompany = (id: string): id is AiCompanyId => AI_COMPANY_IDS.some((one) => one === id);

/** The companies whose key this workspace has. */
async function companies({ nativeTasks }: OwnerRouteContext): Promise<AiCompanyId[]> {
  const { keys } = await nativeTasks!.service.describeKeys();
  return keys.filter(({ configured }) => configured === true).map(({ id }) => id).filter(isCompany);
}

/** What the people who look after the network have to let through: made from what is set up here. What answers on this computer needs no way out. */
function addresses(workspace: string, ais: readonly AiCompanyId[]): { name: string; host: string; port: number }[] {
  const rows: { name: string; host: string; port: number }[] = [];
  const add = (name: string, address: string): void => {
    const host = hostOf(address);
    if (!isHere(host)) rows.push({ name, host, port: portOf(new URL(address)) });
  };
  for (const id of ais) { const route = aiRoute(workspace, id); if (route !== null) add(route.name, route.baseUrl); }
  try {
    for (const channel of loadIntegrationsConfig(workspace).integrations.channels) {
      if (!channel.enabled) continue;
      if (channel.type === "slack_webhook") add(`Messages (${channel.id})`, "https://hooks.slack.com");
      else if ("url" in channel) add(`Messages (${channel.id})`, channel.url);
    }
  } catch { /* no messages are set up here */ }
  return rows;
}

async function view(context: OwnerRouteContext) {
  const { workspace } = context, { settings, seen, problem } = readSavedNetwork(workspace), shell = readCompanyNetwork(shellNetwork(process.env));
  const ais = await companies(context), now = readCompanyNetwork(process.env), next = readCompanyNetwork(withSavedNetwork(process.env, workspace, settings));
  return { proxy: settings.proxy, direct: settings.direct, certificate: settings.certificate === null ? null : certificateNames(workspace, settings.certificate), seen, problem,
    // What the shell names counts first, so the page says it.
    shell: shell.from === null ? null : { name: shell.from, proxy: shell.proxy === null ? null : shownProxy(shell.proxy) },
    shellCertificate: Boolean(shellNetwork(process.env).NODE_EXTRA_CA_CERTS?.trim()),
    now: now.proxy === null ? null : shownProxy(now.proxy), waits: now.proxy !== next.proxy || now.direct !== next.direct,
    ais: AI_COMPANY_IDS.map((id) => ({ id, name: aiCompany(id).name, here: ais.includes(id) })), addresses: addresses(workspace, ais), mac: await macNetwork() };
}

const NOTHING = "Nothing was changed.";

/** Throws when the owner signed out or lost the role meanwhile. */
const stillOwner = (context: OwnerRouteContext) => (): void => {
  if (context.revalidateAuthority?.() === false) throw new SettingsError("ACCOUNT_NEEDED", 403, `You are not signed in as an owner any more. ${NOTHING}`);
};

async function save(req: IncomingMessage, context: OwnerRouteContext): Promise<void> {
  const { workspace } = context, owner = ownerOf(context), { proxy, direct, certificate, seen } = await ownerInput(req, context, saved, NOTHING);
  const certificates = certificate == null ? certificate : typedCertificates(certificate);
  await saveNetwork({ workspace, owner, proxy: typedProxy(proxy), direct: typedDirect(direct), certificates, seen, checkOwner: stillOwner(context) });
  // The certificates count from now on, also in the next chat. The proxy waits for the next start, because Node reads it only then.
  if (nameSavedCertificate(workspace) && certificates) trustThisComputer(certificates);
}

/** Lets the own network in, or shuts it out again. What does not fit is said before AMC looks at the password. */
async function openTo(req: IncomingMessage, context: OwnerRouteContext): Promise<void> {
  const { workspace } = context, owner = ownerOf(context), { password: given, ...input } = await ownerInput(req, context, devices, NOTHING);
  await checkDevices({ workspace, ...input });
  await owner.confirm(given, { about: "opening AMC to the network", nothing: NOTHING });
  await saveDevices({ workspace, owner, ...input, checkOwner: stillOwner(context) });
}

async function tryIt(req: IncomingMessage, context: OwnerRouteContext) {
  ownerOf(context);
  const { workspace } = context, input = await ownerInput(req, context, tried, "Nothing was sent.");
  if (!("proxy" in input)) return tryWayOut(workspace, input.ai, process.env, []);
  const { settings } = readSavedNetwork(workspace);
  const typed = { proxy: typedProxy(input.proxy), direct: typedDirect(input.direct), certificate: input.certificate === null ? null : settings.certificate };
  return tryWayOut(workspace, input.ai, withSavedNetwork(process.env, workspace, typed), input.certificate ? typedCertificates(input.certificate) : []);
}

async function password(req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<void> {
  const input = await ownerInput(req, context, ownPasswordSchema, NOTHING), { passwords, executionAllowed } = context.nativeTasks!;
  if (!passwords) throw notUnderstood();
  apiSuccess(res, await changeOwnPassword(passwords, res, input, executionAllowed));
}

/** Links a phone to the own account, or takes the one of somebody else off. */
async function secondStep(pathname: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext) {
  const { passwords, executionAllowed } = context.nativeTasks ?? {};
  if (!passwords || !executionAllowed) throw notUnderstood();
  return pathname === SECOND_STEP_PATH ? startSecondStep(passwords, res, await ownerInput(req, context, secondStepSchema, NOTHING))
    : takeSecondStepOff(passwords, await ownerInput(req, context, secondStepOffSchema, NOTHING), executionAllowed);
}

/** Reads or changes the rules for signing in. Any owner may, also from another computer of the network, as with roles. */
async function signInRules(method: string, req: IncomingMessage, context: OwnerRouteContext) {
  const { passwords, executionAllowed } = context.nativeTasks ?? {};
  if (!passwords || !executionAllowed) throw notUnderstood();
  return method === "GET" ? readSignInRules(passwords) : changeSignInRules(passwords, await ownerInput(req, context, signInRulesSchema, NOTHING), executionAllowed);
}

/** When an account ends, who answers for somebody who is away, and a mistake in the name for signatures. Any owner may, as with roles. */
async function ownerForPeople(pathname: string, req: IncomingMessage, context: OwnerRouteContext) {
  const { passwords, executionAllowed } = context.nativeTasks ?? {};
  if (!passwords || !executionAllowed) throw notUnderstood();
  if (pathname === SIGNATURE_NAME_PATH) return correctSignatureName(passwords, await ownerInput(req, context, signatureNameSchema, NOTHING), executionAllowed);
  return pathname.endsWith("/ends") ? changeEnd(passwords, await ownerInput(req, context, endsSchema, NOTHING), executionAllowed)
    : changeLent(passwords, await ownerInput(req, context, lendSchema, NOTHING), executionAllowed);
}

/** A draft of rules for an organisation. AMC reads and answers, and keeps nothing: the browser saves the file. */
async function organisationDraft(pathname: string, method: string, req: IncomingMessage, context: OwnerRouteContext) {
  ownerOf(context);
  const place = { workspace: context.workspace, principal: context.nativeTasks!.principalId };
  if (method === "GET") return draftStart(place);
  try {
    return pathname.endsWith("/open") ? { draft: openedDraft((await ownerInput(req, context, openInput, NOTHING)).text) } : await checkedDraft(place, await ownerInput(req, context, draftInput, NOTHING));
  } catch (error) { throw error instanceof DraftRefusal ? new StepRefusal(400, "INPUT_INVALID", error.message) : error; }
}

export async function handleAccountRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    if (pathname === "/api/v1/account/network" && method === "GET") { ownerOf(context); apiSuccess(res, await view(context)); return true; }
    if (pathname === "/api/v1/account/network" && method === "POST") { await save(req, context); apiSuccess(res, await view(context)); return true; }
    if (pathname === "/api/v1/account/network/try" && method === "POST") { apiSuccess(res, await tryIt(req, context)); return true; }
    if (pathname === "/api/v1/account/network/devices" && method === "GET") { ownerOf(context); apiSuccess(res, otherDevices(context.workspace)); return true; }
    if (pathname === "/api/v1/account/network/devices" && method === "POST") { await openTo(req, context); apiSuccess(res, otherDevices(context.workspace)); return true; }
    if (pathname === "/api/v1/account/organisation" && method === "GET") { apiSuccess(res, organisationView()); return true; }
    if (pathname === "/api/v1/account/organisation/draft" && (method === "GET" || method === "POST") || pathname === "/api/v1/account/organisation/draft/open" && method === "POST") { apiSuccess(res, await organisationDraft(pathname, method, req, context)); return true; }
    if (pathname === "/api/v1/account/password" && method === "POST") { await password(req, res, context); return true; }
    if ((pathname === "/api/v1/account/second-step" || pathname === "/api/v1/account/second-step/off") && method === "POST") { apiSuccess(res, await secondStep(pathname, req, res, context)); return true; }
    if (pathname === "/api/v1/account/sign-in-rules" && (method === "GET" || method === "POST")) { apiSuccess(res, await signInRules(method, req, context)); return true; }
    if (OWNER_FOR_PEOPLE_PATHS.includes(pathname) && method === "POST") { apiSuccess(res, await ownerForPeople(pathname, req, context)); return true; }
    return false;
  } catch (error) {
    if (res.headersSent) return true; // the check of the sign-in has answered
    if (respondUsersMutationError(req, error, (status, body) => apiError(res, status, body.error, body.code))) return true;
    if (error instanceof PasswordRefusedError) {
      if (error.retryAfterSeconds) res.setHeader("retry-after", String(error.retryAfterSeconds));
      apiError(res, error.status, error.message, error.status === 429 ? "TOO_MANY_TRIES" : "CODE_WRONG");
    } else if (error instanceof SettingsError) apiError(res, error.statusCode, error.message, error.code);
    else answerRefusal(res, error);
    return true;
  }
}
