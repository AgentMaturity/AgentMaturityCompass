/** Workspace owners may declare a first, storage-only destination for a local A4 project.
 * No remote provider, location inference, registry replacement or plan activation is authorized here. */
import { z } from "zod";
import { apiSuccess } from "../api/apiHelpers.js";
import { appendHumanActionEvent } from "../auth/humanLog.js";
import { activeControlPlanHead } from "../catalog/compiler/activate.js";
import { parseDeploymentProfile } from "../catalog/compiler/compile.js";
import { assertSignedPlan } from "../catalog/compiler/sign.js";
import type { SignedPlan } from "../catalog/compiler/types.js";
import { assertOwnerMode } from "../mode/mode.js";
import { inspectPlanStorage } from "../residency/checkEgress.js";
import { createLocalRegistry, loadDestinationRegistrySnapshot } from "../residency/destinationRegistry.js";
import type { DestinationRegistryV1 } from "../residency/types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { livePrincipal, signedA4Floor } from "./a4Gates.js";
import { verifiedLocalBackend } from "./a4RouteStore.js";
import { a4Fail, callOf, precheck, readJson, type A4Route } from "./a4Router.js";
import { clientRequestIdSchema, headSeqSchema } from "./a4Schema.js";
import { A4StoreError, refreshVolatileFacts } from "./a4Store.js";
import { boundPlanOf } from "./adaptPolicy.js";
import { profileIdOf } from "./spec/adapt.js";

const common = { clientRequestId: clientRequestIdSchema, expectedHeadSeq: headSeqSchema, jurisdiction: z.string().min(1).max(128) };
const storageInput = z.discriminatedUnion("action", [
  z.strictObject({ ...common, action: z.literal("inspect") }),
  z.strictObject({ ...common, action: z.literal("prepare"), reviewDigest: z.string().regex(/^[a-f0-9]{64}$/), confirmLocalStorage: z.literal(true) })
]);
const alreadySet = () => a4Fail(409, "A4_STORAGE_MANAGED", "This workspace already has storage settings or an active plan. Ask the workspace owner to review them.");
const notLocal = () => a4Fail(409, "A4_LOCAL_STORAGE_REQUIRED", "Use this setup only for a local workspace with local keys. Ask the operator to review hosted storage.");
const stale = () => a4Fail(409, "A4_STORAGE_CHANGED", "The project or storage review changed. Check the latest plan before continuing.");

function localBackend(workspace: string) {
  try { return verifiedLocalBackend(workspace); } catch { throw notLocal(); }
}

function localReview(route: A4Route, projectId: string, input: z.infer<typeof storageInput>) {
  const { workspace, store } = route;
  route.assertAuthority?.();
  assertOwnerMode(workspace, "residency init");
  const principal = livePrincipal(store, callOf(route));
  if (principal.authSource !== "LOCAL_USER" || !principal.roles.includes("OWNER")) {
    throw a4Fail(403, "A4_STORAGE_OWNER_REQUIRED", "Only a signed-in local workspace owner can set up evidence storage.");
  }
  if (activeControlPlanHead(workspace) || loadDestinationRegistrySnapshot(workspace).state !== "missing") throw alreadySet();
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
  const registry: DestinationRegistryV1 = {
    schemaVersion: "amc.residency-destinations/v1",
    // An identifier in the reserved .invalid namespace. No network call is made.
    profile: { path: `.amc/residency/a4-${plan.profile.sha256}.json`, storageUrl: "https://workspace.invalid/evidence" },
    destinations: [{ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] }, channels: ["storage"],
      region: { jurisdiction: input.jurisdiction, code: `local-${backend}` }, transferBasis: null }],
    rules: [{ ruleId: "a4-local-only", controlId: "L0-DAT-04", appliesTo: { dataClasses: classes.length ? classes : ["undeclared"], jurisdictions },
      allowedJurisdictions: [input.jurisdiction], acceptsTransferBasis: false }]
  };
  const review = { projectId, projectHead: project.head_digest, principal: principal.key, planDigest: plan.digest, registry, backend };
  const reviewDigest = sha256Hex(canonicalize(review));
  const view = { projectId, jurisdiction: input.jurisdiction, dataClasses: classes, backend, providerAccess: false, reviewDigest };
  if (input.action === "inspect") return { ...view, status: "REVIEW" };
  if (input.reviewDigest !== reviewDigest) throw stale();

  const current = () => {
    route.assertAuthority?.();
    const actor = livePrincipal(store, callOf(route));
    const live = refreshVolatileFacts(workspace, project);
    if (actor.key !== principal.key || !actor.roles.includes("OWNER") || store.readHead(projectId)?.head_digest !== project.head_digest ||
      live.freeze?.active !== false || live.readOnly !== false || localBackend(workspace) !== backend || activeControlPlanHead(workspace)) throw stale();
  };
  try {
    current();
    appendHumanActionEvent({ workspace, type: "A4_LOCAL_STORAGE_REQUESTED", username: principal.username, agentId: project.agent_id,
      payload: { ...view, principal: principal.key, planDigest: plan.digest, projectHead: project.head_digest } });
    createLocalRegistry(workspace, registry, profileBytes, current);
    const checked = inspectPlanStorage(workspace, plan.profile.sha256);
    return { ...view, status: "READY", registrySha256: checked.registrySha256 };
  } catch (error) {
    if (error instanceof A4StoreError) throw error;
    throw a4Fail(409, "A4_STORAGE_NOT_CONFIRMED", "AMC could not confirm this storage rule. Check the signed settings before continuing.");
  }
}

export async function handlePlanStorage(route: A4Route, projectId: string): Promise<true> {
  const { body } = await readJson(route, storageInput);
  apiSuccess(route.res, localReview(route, projectId, body));
  return true;
}
