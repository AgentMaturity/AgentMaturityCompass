import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { clientRequestIdSchema } from "../a4/a4Schema.js";
import { boundPlanOf } from "../a4/adaptPolicy.js";
import { loadA4State } from "../a4/a4State.js";
import { openA4Store, type A4Store } from "../a4/a4Store.js";
import { ACTIVATE_PLAN_EFFECT_ID, catalogTerms } from "../a4/spec/adapt.js";
import { assembleSpecOf, parseProvider } from "../a4/spec/assemble.js";
import { approvalStatusPayload } from "../approvals/approvalEngine.js";
import { activeUserRecord } from "../auth/authApi.js";
import { appendHumanActionEvent } from "../auth/humanLog.js";
import { planReviewIntent } from "../catalog/compiler/sign.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { reviewedDeviceModel } from "../residency/deviceDestination.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { assertOwnerMode, getMode } from "../mode/mode.js";
import { addressChanges, addressFields, aiChanges, aiDeclarationsOf, aiRoute, AiRuleError, aisSchema, declaredAis, pageList } from "../residency/allowedAis.js";
import { aiReplacement, approvedAis, listChanged as changed, requestAis, reviewOpen, useAiApproval, waitingForAis, withdrawStaleAiReview } from "../residency/aiReview.js";
import { registryStatus } from "../residency/admissionWords.js";
import { refusedChatRoutes } from "../studio/chatNext.js";
import { loadDestinationRegistrySnapshot, replaceAiRegistry } from "../residency/destinationRegistry.js";
import { OFFLINE_REHEARSAL, type DestinationRegistryV1 } from "../residency/types.js";
import { isDirectPerson } from "../studio/directPerson.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { readAboutYou } from "../you/aboutYouStore.js";
import { apiError, apiRequestError, apiSuccess, bodyWithoutQuery } from "./apiHelpers.js";
import type { ApiRouteContext } from "./index.js";

const pins = { expectedRegistrySha256: z.string().regex(/^[a-f0-9]{64}$/), clientRequestId: clientRequestIdSchema };
// `addresses`: what the page showed. AMC only compares it and takes the address itself from the workspace.
const update = z.union([z.strictObject({ ...pins, ais: aisSchema, addresses: z.record(z.string(), z.string()).optional() }),
  z.strictObject({ ...pins, approvalRequestId: z.string().regex(/^apprreq_[a-f0-9]{32}$/) })]);
const manual = "An operator wrote this list. Change it with amc residency init.";
const placeOf = (registry: DestinationRegistryV1) => registry.destinations.find(d => d.destinationId === "a4-local")?.region?.jurisdiction ?? null;

function projectAi(ctx: ApiRouteContext, project: string): string | undefined {
  const store = openA4Store(ctx.workspace);
  try {
    const state = loadA4State(store, project, Date.now());
    if (!ctx.roles?.has("OWNER") && !ctx.roles?.has("AUDITOR") &&
      !state.members.some(m => "session:" + m.principalKey === ctx.principalId && m.roles.length)) return;
    return parseProvider(assembleSpecOf(state).answers.find(a => a.questionId === "providers")?.value)?.provider;
  } finally { store.close(); }
}

async function choices(ctx: ApiRouteContext, project?: string) {
  const selected = project ? projectAi(ctx, project) : undefined;
  const ids = new Set<string>(selected ? [selected] : []);
  const native = ctx.nativeTasks;
  if (native) {
    for (const key of (await native.service.describeKeys()).keys) if (key.configured) ids.add(key.id);
    const person = browserPerson(native.principalId);
    const prefs = person && readAboutYou(person);
    if (prefs && prefs !== "damaged") for (const row of prefs.order) if (STUDIO_LOCAL_PROVIDERS.some(id => id === row.provider)) ids.add(row.provider);
    for (const task of native.service.list({ principalId: native.principalId, demo: false, agentId: "default" }))
      if (STUDIO_LOCAL_PROVIDERS.some(id => id === task.provider)) ids.add(task.provider);
  }
  return { ids, selected };
}

function view(ctx: ApiRouteContext, owner: boolean, known?: Awaited<ReturnType<typeof choices>>) {
  const snapshot = loadDestinationRegistrySnapshot(ctx.workspace);
  const registry = snapshot.state === "verified" ? snapshot.registry : null;
  const status = registryStatus(ctx.workspace);
  const moved = registry ? addressChanges(ctx.workspace, registry) : null;
  const state = registry && !pageList(registry) ? "byHand" : status.held || (registry && !moved) ? "held" : registry ? "ready" : "none";
  const canChange = owner && state === "ready" && getMode(ctx.workspace) === "owner";
  const ais = !registry || !moved ? [] : state === "byHand" ? registry.destinations.filter(d => d.channels.includes("provider") && d.destinationId !== OFFLINE_REHEARSAL)
    .map(d => ({ id: d.destinationId, name: d.destinationId, provider: null, place: d.region?.jurisdiction ?? null,
      basisKind: d.transferBasis?.kind ?? null, onThisComputer: false })) : declaredAis(registry, canChange).map(ai =>
        moved.has(ai.provider) ? { ...ai, addressChange: moved.get(ai.provider), onThisComputer: false } : ai);
  const ids = new Set([...(known?.ids ?? []), ...ais.map(a => a.provider).filter((id): id is string => !!id)]);
  const routes = [...ids].flatMap(id => aiRoute(ctx.workspace, id) ?? []);
  const signed = registry && state !== "byHand" ? aiDeclarationsOf(registry) : [];
  const refused = refusedChatRoutes(ctx.workspace, routes.map(row => row.provider));
  return { state, vocabulary: catalogTerms()?.jurisdictions ?? [], place: registry ? placeOf(registry) : null, registrySha256: snapshot.state === "verified" ? snapshot.digestSha256 : null,
    deviceModel: registry && placeOf(registry) ? reviewedDeviceModel(registry, placeOf(registry)!) : null,
    ais, practice: registry?.destinations.some(row => row.destinationId === OFFLINE_REHEARSAL) ?? false,
    canChange, needsYes: status.planActive === true,
    waiting: state === "ready" && snapshot.state === "verified" ? waitingForAis(ctx.workspace, snapshot, canChange) : null,
    choices: routes.map(({ provider, name, onThisComputer, match }) => ({ provider, name, onThisComputer,
      allowed: !refused.has(provider), project: provider === known?.selected, ...addressFields(provider, match, signed.find(ai => ai.provider === provider)?.match) })) };
}

// Hold the same ledger write transaction as opening an effect, through publication of the new pair.
function checkReviews(store: A4Store, digest: string): void {
  for (const project of store.listProjects()) {
    const links = store.readChain(project.project_id);
    for (const link of links) {
      if (link.kind !== "EFFECT_GATE_OPENED" || link.body.effect !== ACTIVATE_PLAN_EFFECT_ID) continue;
      const status = approvalStatusPayload({ workspace: store.workspace, agentId: project.agent_id, approvalId: String(link.body.approvalRequestId) }).status;
      if (status !== "PENDING" && status !== "QUORUM_MET") continue;
      const state = loadA4State(store, project.project_id, Date.now());
      const { plan } = boundPlanOf(state, { revision_no: link.revisionNo });
      if (link.body.intentHash === sha256Hex(canonicalize(planReviewIntent(plan, digest).intentPayload)))
        throw reviewOpen();
    }
  }
}

function change(ctx: ApiRouteContext, owner: string, input: z.infer<typeof update>): number {
  const { workspace } = ctx;
  assertOwnerMode(workspace, "residency init");
  const active = loadActiveCompiledPolicy(workspace)?.profileSha256 ?? null;
  const assertCurrent = () => {
    if ((loadActiveCompiledPolicy(workspace)?.profileSha256 ?? null) !== active) throw changed();
    if (!ctx.revalidateAuthority?.()) throw changed();
    const user = activeUserRecord(workspace, owner);
    if (!user?.roles.includes("OWNER")) throw new AiRuleError("OWNER_REQUIRED", "Only an owner can change this.");
    return user;
  };
  const user = assertCurrent();
  const snapshot = loadDestinationRegistrySnapshot(workspace);
  if (snapshot.state !== "verified" || input.expectedRegistrySha256 !== snapshot.digestSha256) throw changed();
  const { registry } = snapshot;
  if (!pageList(registry)) throw new AiRuleError("AI_LIST_MANUAL", manual);
  if (!addressChanges(workspace, registry)) throw new AiRuleError("AI_LIST_UNREADABLE", "AMC cannot check the AI addresses. Ask an owner to check Connections.");
  if (registryStatus(workspace).held) throw changed();
  const store = openA4Store(workspace);
  try {
    return store.ledger.db.transaction(() => {
      assertCurrent();
      const live = loadDestinationRegistrySnapshot(workspace);
      if (live.state !== "verified" || live.digestSha256 !== snapshot.digestSha256) throw changed();
      checkReviews(store, snapshot.digestSha256);
      const approved = "approvalRequestId" in input ? approvedAis(workspace, snapshot, input.approvalRequestId) : null;
      const ais = "ais" in input ? input.ais : approved!.payload.ais;
      const next = aiReplacement(workspace, registry, ais, catalogTerms()?.jurisdictions ?? []);
      // The owner said yes to the addresses on the page. An AI that stands elsewhere by now needs a new yes.
      if ("ais" in input && declaredAis(next, false, registry).some(ai => ai.address !== input.addresses?.[ai.provider])) throw changed();
      const { added, changed: revised } = aiChanges(aiDeclarationsOf(registry), aiDeclarationsOf(next, ais));
      const needsYes = active !== null && (added.length > 0 || revised.length > 0);
      const record = (registrySha256: string, approvalRequestId: string | null) =>
        appendHumanActionEvent({ workspace, type: "ALLOWED_AIS_REQUESTED", username: user.username,
          payload: { principal: ctx.principalId, clientRequestId: input.clientRequestId, previous: snapshot.digestSha256,
            registrySha256, before: declaredAis(registry), ais: declaredAis(next, false, registry), needsYes, approvalRequestId } });
      if (needsYes && !approved) {
        requestAis(workspace, snapshot, next, { initiator: owner, askedBy: user.username, clientRequestId: input.clientRequestId, ais },
          assertCurrent, record);
        return 202;
      }
      if (approved && !needsYes) throw changed();
      replaceAiRegistry(workspace, snapshot.digestSha256, next, active, assertCurrent, digest => {
        if ("approvalRequestId" in input) useAiApproval(workspace, input.approvalRequestId, approved!.payload, digest);
        else if (digest !== snapshot.digestSha256) withdrawStaleAiReview(workspace, snapshot);
        record(digest, "approvalRequestId" in input ? input.approvalRequestId : null);
      });
      return 200;
    }).immediate();
  } finally { store.close(); }
}

export async function handleAllowedAisRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, ctx: ApiRouteContext): Promise<boolean> {
  if (pathname !== "/api/v1/policy/allowed-ais") return false;
  res.setHeader("cache-control", "no-store");
  const person = ctx.principalId ?? ctx.nativeTasks?.principalId;
  if (!person?.startsWith("session:") || ctx.nativeTasks?.demo || ctx.adminToken) {
    apiError(res, 403, "Sign in to see the rules.", "PERSON_REQUIRED");
    return true;
  }
  const owner = isDirectPerson(req, { authSource: person.split(":")[1]!, roles: [...ctx.roles ?? []] }, "OWNER");
  try {
    if (pathname === "/api/v1/policy/allowed-ais" && method === "GET") {
      const params = new URL(req.url ?? pathname, "http://localhost").searchParams;
      const query = z.strictObject({ project: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional() }).safeParse(Object.fromEntries(params));
      if (!query.success || params.getAll("project").length > 1) apiError(res, 400, "Check the project name.", "QUERY_INVALID");
      else {
        const known = registryStatus(ctx.workspace).held ? undefined : await choices(ctx, query.data.project);
        apiSuccess(res, view(ctx, owner && !!ctx.nativeTasks?.executionAllowed(), known));
      }
    } else if (method !== "POST" || !owner || !ctx.browserOwnerId || person !== "session:LOCAL_USER:" + ctx.browserOwnerId || !ctx.revalidateAuthority) {
      apiError(res, 403, "Only an owner can change this.", "OWNER_REQUIRED");
    } else if (pathname === "/api/v1/policy/allowed-ais" && method === "POST") {
      const status = change(ctx, ctx.browserOwnerId, await bodyWithoutQuery(req, update));
      apiSuccess(res, view(ctx, true), status);
    }
  } catch (error) {
    if (res.headersSent) return true;
    if (error instanceof AiRuleError) apiError(res, error.code === "OWNER_REQUIRED" ? 403 : error.code.startsWith("A4_AI_") ? 400 : 409, error.message, error.code);
    else apiRequestError(res, error, "AMC could not confirm the AI list. Open it again to check.", 409);
  }
  return true;
}
