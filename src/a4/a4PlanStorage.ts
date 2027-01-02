/** Workspace owners may declare local storage or prepare a profile under the same signed settings.
 * No location inference, registry replacement or plan activation is authorized here. */
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { appendHumanActionEvent } from "../auth/humanLog.js";
import { activeControlPlanHead, activeControlSnapshot } from "../catalog/compiler/activate.js";
import { parseDeploymentProfile } from "../catalog/compiler/compile.js";
import { assertSignedPlan } from "../catalog/compiler/sign.js";
import type { SignedPlan } from "../catalog/compiler/types.js";
import { assertOwnerMode } from "../mode/mode.js";
import { declaredStorageDestination, inspectPlanStorage } from "../residency/checkEgress.js";
import { createLocalRegistry, loadDestinationRegistrySnapshot, loadPinnedDeploymentProfile, prepareStorageProfile } from "../residency/destinationRegistry.js";
import { aiDestinations, AiRuleError, aisSchema, declaredAis, practiceDestination } from "../residency/allowedAis.js";
import type { DestinationRegistryV1 } from "../residency/types.js";
import { localExampleDestination, reviewedDeviceModel } from "../residency/deviceDestination.js";
import { onDeviceModel } from "../llm/providers/onDevice.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { livePrincipal, signedA4Floor } from "./a4Gates.js";
import { verifiedLocalBackend } from "./a4RouteStore.js";
import { a4Fail, callOf, precheck, priorReplay, readJson, type A4Route } from "./a4Router.js";
import { clientRequestIdSchema, headSeqSchema } from "./a4Schema.js";
import { A4StoreError, refreshVolatileFacts } from "./a4Store.js";
import { boundPlanOf } from "./adaptPolicy.js";
import { catalogTerms, profileIdOf } from "./spec/adapt.js";

const common = { clientRequestId: clientRequestIdSchema, expectedHeadSeq: headSeqSchema, jurisdiction: z.string().min(1).max(128) };
const initial = { ...common, ais: aisSchema.optional(), allowOfflineProbe: z.literal(true).optional(), allowDeviceExample: z.literal(true).optional() };
const storageInput = z.discriminatedUnion("action", [
  z.strictObject({ ...initial, action: z.literal("inspect") }),
  z.strictObject({ ...initial, action: z.literal("prepare"), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmLocalStorage: z.literal(true) }),
  z.strictObject({ ...common, action: z.literal("stage"), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmProfileUpdate: z.literal(true) })
]);
const alreadySet = () => a4Fail(409, "A4_STORAGE_MANAGED", "This workspace already has storage settings or an active plan. Ask the workspace owner to review them.");
const notLocal = () => a4Fail(409, "A4_LOCAL_STORAGE_REQUIRED", "Use this setup only for a local workspace with local keys. Ask the operator to review hosted storage.");
const stale = () => a4Fail(409, "A4_STORAGE_CHANGED", "The project or storage review changed. Check the latest plan before continuing.");

function localBackend(workspace: string) {
  try { return verifiedLocalBackend(workspace); } catch { throw notLocal(); }
}

function storageOwner(route: A4Route) {
  const { workspace, store } = route;
  route.assertAuthority?.();
  assertOwnerMode(workspace, "residency init");
  const principal = livePrincipal(store, callOf(route));
  if (principal.authSource !== "LOCAL_USER" || !principal.roles.includes("OWNER")) {
    throw a4Fail(403, "A4_STORAGE_OWNER_REQUIRED", "Only a signed-in local workspace owner can set up evidence storage.");
  }
  return principal;
}

function localReview(route: A4Route, projectId: string, input: z.infer<typeof storageInput>, principal: ReturnType<typeof storageOwner>) {
  const { workspace, store } = route;
  const previous = activeControlSnapshot(workspace);
  const snapshot = loadDestinationRegistrySnapshot(workspace);
  if (previous ? snapshot.state !== "verified" : snapshot.state !== "missing") throw alreadySet();
  const backend = localBackend(workspace);
  signedA4Floor(workspace);
  const state = precheck(route, projectId, "openEffect", input.expectedHeadSeq, true);
  const { project } = state;
  if (project.stage !== "adapt" || state.practice) throw stale();
  const { plan, build } = boundPlanOf(state, project);
  if (plan.status !== "ready" || plan.profile.profileId !== profileIdOf(projectId)) throw stale();
  assertSignedPlan(workspace, { plan, signature: build.signature as SignedPlan["signature"] });
  const revision = state.revisions.find(row => row.revision_no === project.revision_no);
  if (!revision) throw stale();
  const profile = parseDeploymentProfile((JSON.parse(revision.spec_json) as { profile: unknown }).profile);
  const profileBytes = Buffer.from(canonicalize(profile));
  if (sha256Hex(profileBytes) !== plan.profile.sha256 || profile.deployment.deploymentId !== projectId) throw stale();
  const jurisdictions = profile.jurisdictions.value ?? [];
  if (!jurisdictions.includes(input.jurisdiction)) throw a4Fail(400, "A4_LOCATION_REQUIRED", "Select a location already in this plan. Add it to the project first if it is missing.");
  const classes = profile.dataClasses.value ?? [];
  if (previous && snapshot.state === "verified") {
    const live = previous.signed.plan;
    if (live.profile.sha256 === plan.profile.sha256 || live.profile.profileId !== plan.profile.profileId ||
      declaredStorageDestination(snapshot.registry)?.region?.jurisdiction !== input.jurisdiction) throw alreadySet();
    try {
      const { deployment } = loadPinnedDeploymentProfile(workspace, snapshot.registry, live.profile.sha256);
      if (deployment.deploymentId !== projectId || deployment.tenantId !== profile.deployment.tenantId ||
        deployment.workspaceId !== profile.deployment.workspaceId ||
        inspectPlanStorage(workspace, live.profile.sha256).registrySha256 !== snapshot.digestSha256 ||
        inspectPlanStorage(workspace, plan.profile.sha256, profile).registrySha256 !== snapshot.digestSha256) throw stale();
    } catch { throw a4Fail(409, "A4_STORAGE_INCOMPATIBLE", "The existing rules must cover both versions of this project. Ask the owner to check the data and location."); }
  }
  const allowOfflineProbe = input.action !== "stage" && input.allowOfflineProbe === true;
  const allowDeviceExample = input.action !== "stage" && input.allowDeviceExample === true;
  if (previous && (allowOfflineProbe || allowDeviceExample || (input.action !== "stage" && input.ais))) throw stale();
  if (allowDeviceExample && !onDeviceModel()) throw a4Fail(409, "A4_MODEL_UNAVAILABLE", "Use the AMC app with its built-in model on this computer.");
  const destinations = (() => {
    try { return aiDestinations(input.action === "stage" ? [] : input.ais ?? [], input.jurisdiction, catalogTerms()?.jurisdictions ?? [], workspace); }
    catch (error) {
      if (error instanceof AiRuleError) throw a4Fail(400, error.code, error.message);
      throw error;
    }
  })();
  const registry: DestinationRegistryV1 = snapshot.state === "verified" ? snapshot.registry : {
    schemaVersion: "amc.residency-destinations/v1",
    // An identifier in the reserved .invalid namespace. No network call is made.
    profile: { path: `.amc/residency/a4-${plan.profile.sha256}.json`, storageUrl: "https://workspace.invalid/evidence" },
    destinations: [{ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] }, channels: ["storage"],
      region: { jurisdiction: input.jurisdiction, code: `local-${backend}` }, transferBasis: null }, ...(allowOfflineProbe ? [practiceDestination(input.jurisdiction)] : []),
      ...(allowDeviceExample ? [localExampleDestination(input.jurisdiction)] : []), ...destinations],
    rules: [{ ruleId: "a4-local-only", controlId: "L0-DAT-04", appliesTo: { dataClasses: classes.length ? classes : ["undeclared"], jurisdictions },
      allowedJurisdictions: [input.jurisdiction], acceptsTransferBasis: destinations.some(row => !!row.transferBasis) }]
  };
  const action = previous ? "stage" : "prepare";
  const previousPlan = previous?.signed.plan.digest ?? null;
  const activeEntry = previous?.entrySha256 ?? null;
  const review = { projectId, projectHead: project.head_digest, principal: principal.key, planDigest: plan.digest, registry, backend,
    action, activeEntry, registrySha256: snapshot.state === "verified" ? snapshot.digestSha256 : null };
  const reviewDigest = sha256Hex(canonicalize(review));
  const view = { projectId, jurisdiction: input.jurisdiction, dataClasses: classes, backend, action, previousPlan, allowOfflineProbe,
    ais: declaredAis(registry).map(({ provider, place, basisKind, address }) => ({ provider, jurisdiction: place, basisKind, ...(address === undefined ? {} : { address }) })),
    allowDeviceExample, deviceModel: reviewedDeviceModel(registry, input.jurisdiction),
    providerAccess: registry.destinations.some(row => row.channels.includes("provider")), reviewDigest };
  if (input.action === "inspect") return { ...view, status: "REVIEW", registrySha256: review.registrySha256 };
  if (input.action !== action || input.reviewDigest !== reviewDigest) throw stale();

  const current = () => {
    route.assertAuthority?.();
    const actor = livePrincipal(store, callOf(route));
    const live = refreshVolatileFacts(workspace, project);
    if (actor.key !== principal.key || !actor.roles.includes("OWNER") || store.readHead(projectId)?.head_digest !== project.head_digest ||
      live.freeze?.active !== false || live.readOnly !== false || localBackend(workspace) !== backend || activeControlPlanHead(workspace) !== activeEntry) throw stale();
  };
  try {
    current();
    appendHumanActionEvent({ workspace, type: previous ? "A4_STORAGE_REVISION_REQUESTED" : "A4_LOCAL_STORAGE_REQUESTED", username: principal.username, agentId: project.agent_id,
      payload: { ...view, principal: principal.key, planDigest: plan.digest, projectHead: project.head_digest } });
    if (snapshot.state === "verified") prepareStorageProfile(workspace, snapshot, profile, current);
    else createLocalRegistry(workspace, registry, profileBytes, current);
    const checked = inspectPlanStorage(workspace, plan.profile.sha256);
    if (review.registrySha256 && checked.registrySha256 !== review.registrySha256) throw stale();
    return { ...view, status: previous ? "STAGED" : "READY", registrySha256: checked.registrySha256 };
  } catch (error) {
    if (error instanceof A4StoreError) throw error;
    throw a4Fail(409, "A4_STORAGE_NOT_CONFIRMED", "AMC could not confirm this storage rule. Check the signed settings before continuing.");
  }
}

export async function handlePlanStorage(route: A4Route, projectId: string): Promise<true> {
  const { body, request } = await readJson(route, storageInput);
  if (!request) throw a4Fail(403, "A4_STORAGE_OWNER_REQUIRED", "Sign in as the workspace owner to set up storage.");
  const result = route.store.ledger.db.transaction(() => {
    const principal = storageOwner(route);
    const replay = priorReplay(route.store, request, projectId);
    if (replay) return replay;
    const answer = localReview(route, projectId, body, principal);
    route.store.rememberRequest(request, projectId, answer);
    return answer;
  }).immediate();
  apiSuccess(route.res, result);
  return true;
}
