/**
 * OpenAPI for /api/v1/a4 (P1-57; design §12.1), on the native task pattern. Every route is a preview route, on by default: under
 * AMC_A4_PREVIEW=0 it answers 404 A4_PREVIEW_DISABLED. Response bodies name their published contract
 * (spec/schemas/v1/a4-*.schema.json); result routes gain ClaimResult through withClaimResponses.
 */
import { aiDeclarations } from "./rulesOpenapi.js";
import { KEY_DAYS, KEY_LIMITS_USD } from "../identity/openRouterSignIn.js";
import { AI_COMPANY_IDS } from "../llm/aiCompanies.js";
import { STUDIO_DRAFT_CONNECTIONS, STUDIO_DRAFT_PROVIDERS, STUDIO_PRACTICE_CONNECTIONS, STUDIO_PRACTICE_PROVIDERS, STUDIO_TRIAL_CONNECTIONS, STUDIO_TRIAL_ROUTES } from "../llm/studioProviders.js";
import { NATIVE_TASK_MAX_MESSAGES, STUDIO_LOCAL_PROVIDERS, STUDIO_TRIAL_PROVIDERS } from "./nativeTaskTypes.js";
import { ruleKinds } from "../attest/replyCheckSchema.js";
import type { OpenApiOperation } from "./openapiTypes.js";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const string = { type: "string" };
const integer = { type: "integer", minimum: 0 };
const digest = { type: "string", pattern: "^[a-f0-9]{64}$" };
const stage = { type: "string", enum: ["aspire", "assemble", "adapt", "activate"] };
const company = { type: "string", enum: [...AI_COMPANY_IDS] };
const requestId = { type: "string", pattern: "^[A-Za-z0-9_-]{8,128}$", description: "Owner-scoped idempotency key; a retry with the same key and body answers the recorded result." };
const reason = { type: "string", minLength: 1, maxLength: 2000 };
const content = { type: "string", minLength: 1, maxLength: 65536,
  description: "Human-authored text; stored encrypted in the project's blob store, never inline. Required while the stage has no producer; beside a producer it is the member's own statement." };
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: "object", additionalProperties: false, required, properties });
const control = (properties: Record<string, unknown> = {}, required = Object.keys(properties)) =>
  object({ ...properties, expectedHeadSeq: integer, clientRequestId: requestId }, [...required, "expectedHeadSeq", "clientRequestId"]);
const json = (description: string, schema: Record<string, unknown>) => ({ description, content: { "application/json": { schema } } });
const path = (name: string, schema: Record<string, unknown> = string) => ({ name, in: "path", required: true, schema });
const query = (name: string, schema: Record<string, unknown>, description: string) => ({ name, in: "query", required: false, schema, description });
const mutationHeaders = [
  { name: "x-amc-native-intent", in: "header", required: true, schema: { type: "string", enum: ["task-workspace-v1"] },
    description: "Explicit native mutation intent." },
  { name: "x-amc-native-csrf", in: "header", required: true, schema: string,
    description: "Required with a human session cookie; obtain nativeCsrfToken from GET /auth/me. Never use in a URL." },
  { name: "Origin", in: "header", required: true, schema: string, description: "Required for cookie mutations; must match a configured browser origin and the request Host." }
];
const project = path("projectId", { type: "string", pattern: "^a4p_[0-9a-f]{32}$" });
const releasePath = path("releaseId", { type: "string", pattern: "^a4r_[0-9a-f]{32}$" });

function operation(summary: string, response: string, options: { write?: boolean; localOwnerResponse?: string; conflict?: string; body?: string; status?: string; parameters?: Array<Record<string, unknown>> } = {}): OpenApiOperation {
  const status = options.status ?? "200";
  return {
    summary, tags: ["Studio", "A4 Forge"], security: options.write ? [{ sessionCookie: [] }] : [{ adminToken: [] }, { sessionCookie: [] }],
    parameters: [...(options.parameters ?? []), ...(options.write ? mutationHeaders : [])],
    ...(options.body ? { requestBody: { required: true, content: { "application/json": { schema: ref(options.body) } } } } : {}),
    responses: {
      [status]: json(options.localOwnerResponse ?? (options.write ? "Recorded transition (or the recorded result of a retried request ID)." : "Current A4 state; no-store."), ref(response)),
      "400": json("Invalid body or query, an identity or trust field in the body, SOD_VIOLATION or HYPOTHESIS_SOURCE_MISMATCH.", ref("A4Error")),
      "401": json("No authenticated Studio session (A4 routes are served only through native Studio admission).", ref("A4Error")),
      "403": json("DEMO_REFUSED, ADMIN_TOKEN_REFUSED (the admin token reads only), NATIVE_READ_ONLY, role class or project membership refused.", ref("A4Error")),
      "404": json("A4_PREVIEW_DISABLED under AMC_A4_PREVIEW=0, or an unknown project, gate or route.", ref("A4Error")),
      "409": json("A4_STALE_HEAD (with head and diff), A4_GATE_STALE, A4_ON_HOLD or A4_NOT_READY naming the items, RESOURCE_DRIFTED, REQUEST_CONFLICT or an integrity failure (A4_INTEGRITY_FAILED with detail {status: BLOCKED, reasonCodes: [A4_INTEGRITY_FAILED]} and no row named; GET …/verify reports the problems)." +
        (options.conflict ? " " + options.conflict : ""), ref("A4Error")),
      "423": json("A4_VAULT_LOCKED: unlock the vault to record this.", ref("A4Error")),
      ...(options.body === "A4ChatGPTConnection" ? { "503": json("A4_CHATGPT_LATER. Sign-in kept. Try again later.", ref("A4Error")) } : {}),
      "500": json("The outcome is uncertain; reload the project before retrying.", ref("A4Error"))
    }
  };
}

const read = (summary: string, parameters: Array<Record<string, unknown>> = []) => operation(summary, "A4Response", { parameters: [project, ...parameters] });
const readResult = (summary: string, parameters: Array<Record<string, unknown>> = []) =>
  operation(summary, "A4ResultResponse", { parameters: [project, ...parameters] });
const write = (summary: string, body: string, parameters: Array<Record<string, unknown>> = [], status = "200") =>
  operation(summary, "A4MutationResponse", { write: true, body, status, parameters: [project, ...parameters] });

const uuid = { type: "string", format: "uuid" };
const exampleRevision = { type: "integer", minimum: 1 };
const exampleReason = { type: "string", minLength: 1, maxLength: 500, description: "One line without secrets." };
function clinicEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  const root = "/api/v1/a4/examples", run = root + "/{id}", request = run + "/approvals/requests/{requestId}";
  const id = path("id", uuid), approval = path("requestId");
  function clinic(summary: string, parameters = [id], body?: string, response = "A4ClinicResponse"): OpenApiOperation {
    const op = operation(summary, response, { write: !!body, body, parameters });
    op.security = [{ sessionCookie: [] }];
    op.description = "Direct local owner only. Made-up data. No AI ran.";
    op.responses = { ...op.responses,
      "403": json("Only the owner who started this example can open it.", ref("A4ClinicForbidden")), "404": json("EXAMPLE_MISSING or A4_PREVIEW_DISABLED", ref("A4Error")),
      "409": json("EXAMPLE_CHANGED or NOT_SEALED", ref("A4Error")), "503": json("EXAMPLE_UNAVAILABLE", ref("A4Error")) };
    if (body === "A4ClinicStart") op.responses["201"] = json("Stopped before writing.", ref(response));
    return op;
  }
  const file = clinic("Download the sealed letter case. Get the check code separately from the sealed example.");
  file.responses = { ...file.responses, "200": { description: "North Clinic case file",
    content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } } };
  return {
    [root]: { post: clinic("Start North Clinic or reopen the same request", [], "A4ClinicStart") },
    [run]: { get: clinic("Read progress"), delete: clinic("Remove verified example files", [id], "A4ClinicRemove", "A4ClinicRemoved") },
    [run + "/continue"]: { post: clinic("Release this stop and ask for the letter", [id], "A4ClinicContinue") },
    [request + "/view"]: { get: clinic("Review the letter", [id, approval], undefined, "A4ClinicView") },
    [request + "/decide"]: { post: clinic("Decide on the reviewed letter", [id, approval], "A4ClinicDecision") },
    [run + "/file"]: { get: file }
  };
}

export function a4Endpoints(): Record<string, Record<string, OpenApiOperation>> {
  const p = "/api/v1/a4/projects/{projectId}";
  const stagePath = path("stage", stage);
  const reviewConflict = "A4_REVIEW_EVIDENCE_ID if a reply passed the selected text checks but appears to contain an AMC evidence ID. This request does not return the reply.";
  const handoff = (body: string, summary: string, localOwnerResponse: string, conflict?: string) =>
    ({ post: operation(summary, "A4Response", { write: true, parameters: [project], body, localOwnerResponse, conflict }) });
  const attach = write("Attach results of the project's executed improvement plan as signed, self-reported evidence (owner)", "A4MechanicAttach");
  attach.responses = { ...attach.responses,
    "200": json("A retry returned the recorded transition for this request ID.", ref("A4MutationResponse")),
    "201": json("Attached the result of the signed plan named in the latest tuning step.", ref("A4MechanicAttached"))
  };
  const keys = operation("See, save, test or remove the key of one AI company, ask what is left there, list its models, see which model servers run on this computer, test the search service, or start a sign-in with OpenRouter", "A4Response", {
    write: true, body: "A4CompanyKeys", localOwnerResponse: "Local owner or first person before account setup. A local operator may ask only for the models and for what runs on this computer. The companies and whether a key is saved, the search service and what keeps agents from using it, a test result, what is left, the models, what runs on this computer, or the page to open. No answer holds a key.",
    conflict: "A4_KEY_REPLACE (confirm replacement), A4_KEY_FROM_ENVIRONMENT, A4_KEY_MISSING, A4_KEY_STORE_UNUSABLE or A4_MODELS_UNAVAILABLE." });
  keys.responses = { ...keys.responses,
    "422": json("A4_KEY_REFUSED, A4_KEY_OTHER_COMPANY or A4_KEY_OTHER_ADDRESS: this key does not go there. Nothing was saved, and an older key stays.", ref("A4Error")),
    "423": json("A4_KEY_STORE_LOCKED: this AMC cannot open the key store. The sentence says how to start AMC so that it opens.", ref("A4Error")) };
  const picture = operation("Have OpenAI make one picture with the saved key", "A4Response", { write: true, body: "A4Picture",
    localOwnerResponse: "Whoever may chat on this computer. The JPEG as base64, its SHA-256, its size, what it cost and the row of the record. AMC keeps no copy.",
    conflict: "A4_KEY_MISSING, PICTURE_LIMITS, PICTURE_BUSY, PICTURE_NO_RECORD or PROXY_UNUSABLE. Nothing was sent." });
  picture.responses = { ...picture.responses,
    "422": json("PICTURE_WORDS, PICTURE_KEY or PICTURE_MONEY: OpenAI refused the words, the key or the account.", ref("A4Error")),
    "502": json("PICTURE_LATER, PICTURE_GONE or PICTURE_FAILED: no picture came from OpenAI.", ref("A4Error")) };
  const connection = (body: string, summary: string) => {
    const post = operation(summary, "A4Response", {write:true, body,
      localOwnerResponse:"Local owner only. Review the changed files, warnings and digest. Apply once within five minutes.",
      conflict:"REVIEW_CHANGED, UNTRUSTED, LAST_CHANNEL or UNSUPPORTED_MODE."});
    post.responses = { ...post.responses, "429": json("Too many open reviews.",ref("A4Error")),
      "503": json("WRITE_INCOMPLETE. Check the saved settings.",ref("A4Error")) };
    return {post};
  };
  const paths: Record<string, Record<string, OpenApiOperation>> = {
    "/api/v1/a4/connections/channels": connection("A4Channels","Review or apply a change of a place for messages: Slack, Microsoft Teams or an own web address"),
    "/api/v1/a4/connections/watch": connection("A4Watch","Print a command, review or apply a hook change"),
    [`${p}/mechanic/attach`]: { post: attach },
    "/api/v1/a4/connections/keys": { post: keys },
    "/api/v1/a4/connections/picture": { post: picture },
    "/api/v1/a4/connections/practice": { post: operation("Review a model connection, approve it, run a practice check or withdraw approval",
      "A4Response", { write: true, body: "A4PracticeConnection",
        localOwnerResponse: "Local owner only. Returns the requested selection, review, registration, run receipt or revocation. A run sends the practice prompt to the approved model." }) },
    "/api/v1/a4/catalog-refresh": {
      get: { ...operation("Compare the active local project with a known catalog update during a storage hold", "A4Response"),
        security: [{ sessionCookie: [] }] },
      post: operation("Request a comparison review, approve or decline as a separate reviewer, or apply an unchanged policy as the requesting owner",
        "A4Response", { write: true, localOwnerResponse: "Local workspace only. Signed review status or the new control plan revision.", body: "A4CatalogRefresh" })
    },
    [`${p}/stages/adapt/storage`]: { post: operation("Review local storage, save a first rule or prepare the revised profile of the same project",
      "A4Response", { write: true, parameters: [project], body: "A4PlanStorage",
        localOwnerResponse: "Local owner only. Review the fingerprint, then explicitly confirm the same choice. The first rule can include declared AIs, offline rehearsal and a built-in example. Review includes provider, jurisdiction and basis kind for each AI. A revised profile cannot change destinations or activate a plan." }) },
    "/api/v1/a4/options": { get: operation("A4 vocabularies, limits, question banks and this workspace's signing route", "A4Response") },
    "/api/v1/a4/connections/chatgpt": { post: operation("Connect, list ChatGPT models or end the current local ChatGPT session",
      "A4ChatGPTStatus", { write: true, conflict: "A4_CHATGPT_SIGN_IN or A4_CHATGPT_UNAVAILABLE.",
        localOwnerResponse: "Local owner or first person before account setup. Sign-in status, authorization link or model choices.", body: "A4ChatGPTConnection" }) },
    "/api/v1/a4/connections/local-models": { post: operation("List the selected fixed loopback server’s model IDs on this computer",
      "A4Response", { write: true, localOwnerResponse: "Local owner or first person before account setup. The configured local model choices.", body: "A4LocalModels" }) },
    ...clinicEndpoints(),
    "/api/v1/a4/starters": { get: operation("Editable fictional tasks and a separate directory of official sources, pack links, review dates and open checks", "A4Response") },
    "/api/v1/a4/inbox": { get: operation("All visible projects with blockers, holds, gates and the actions available to the caller", "A4Response") },
    "/api/v1/a4/projects": {
      get: operation("Projects this principal reads (members; workspace OWNER and AUDITOR read all)", "A4Response"),
      post: operation("Create a project (human session with OPERATOR or OWNER; an agent whose config, context graph or target profile exists needs OWNER)", "A4MutationResponse",
        { write: true, body: "A4CreateProject", status: "201", conflict: "CHAT_CHANGED if the selected chat or answer changed." })
    },
    "/api/v1/a4/people": {
      post: operation("A signed-in workspace owner can invite an operator, an approver, an auditor, an approver and auditor, or a viewer. The first password appears once. A name in use returns 409", "A4Response",
        { write: true, body: "A4People", status: "201" })
    },
    [p]: { get: readResult("Project head, members, revision, gates and readiness (amc.a4-project/v1). Optional fromChat gives taskId and answerSha256 from the signed creation. Optional gateRules list the eight approval rules and any second request. safetyTest gives the latest qualifying test for this agent or null.") },
    [`${p}/readiness`]: { get: readResult("Readiness for this person (amc.a4-readiness/v1). Optional deciders gives the remaining voter count and sign-in names for the next or pending gate. The count is null when unknown. Only the requester, eligible voters, auditors and owners see names.", [query("stage", stage, "Defaults to the head stage.")]) },
    [`${p}/events`]: { get: read("Poll: events folded from the chain, the head and presence", [
      query("cursor", integer, "The next seq to read (0 for all)."), query("card", string, "Only events on this card.")]) },
    [`${p}/revisions`]: { get: read("Revision summaries with optional planNo counting proposals in that stage, null before its first proposal") },
    [`${p}/revisions/diff`]: { get: read("Changed specification and resource slots between two revisions", [
      query("from", integer, "Revision number."), query("to", integer, "Revision number.")]) },
    [`${p}/revisions/{revisionNo}`]: { get: read("One revision (amc.a4-revision/v1)", [path("revisionNo", integer)]) },
    [`${p}/revisions/{revisionNo}/resolved`]: { get: read("One revision with its derived parts resolved and checked (amc.a4-revision-resolved/v1)",
      [path("revisionNo", integer)]) },
    [`${p}/transitions`]: { get: read("Transitions (amc.a4-transition/v1), at most 512 per page", [query("cursor", integer, "The first seq to return.")]) },
    [`${p}/gates`]: { get: read("Gates with their decisions and quorum (amc.a4-gate/v1)") },
    [`${p}/trial/review`]: { post: operation("Preview one tool-free fictional example for the signed-in local owner. No model is called.", "A4Response",
      { write: true, localOwnerResponse: "Local owner only. Preview and digest of the proposed request.", body: "A4TrialReview", parameters: [project] }) },
    [`${p}/trial/run`]: { post: operation("Run the reviewed example once as a native task. This never grants approval or deployment.", "A4Response",
      { write: true, localOwnerResponse: "Local owner only. The requested task and its initial status.", body: "A4TrialRun", parameters: [project] }) },
    [`${p}/trial/station/review`]: { post: operation("Review two fictional handoffs for the project’s signed industry pack.", "A4Response",
      { write: true, localOwnerResponse: "Both prompts, model, recorder fingerprint and review digest.", body: "A4StationReview", parameters: [project] }) },
    [`${p}/trial/station/run`]: { post: operation("Check both decisions on a disposable local board once.", "A4ResultResponse",
      { write: true, localOwnerResponse: "Signed exercise outcome and portable replay evidence.", body: "A4StationRun", parameters: [project] }) },
    [`${p}/trial/drafts/review`]: { post: operation("Review two fictional inputs and optional local text checks for each draft.", "A4Response",
      { write: true, localOwnerResponse: "Instructions, file names, task IDs and a digest for this pair. Desktop Codex uses two requests on the signed-in ChatGPT plan.", body: "A4DraftReview", parameters: [project] }) },
    [`${p}/trial/drafts/run`]: { post: operation("Start both reviewed drafts on this computer. AMC supplies no tools.", "A4Response",
      { write: true, localOwnerResponse: "Parent task ID and startup status.", body: "A4DraftRun", parameters: [project] }) },
    [`${p}/trial/drafts/read`]: { post: operation("Read both replies after their recorded requests and seals verify.", "A4Response",
      { write: true, localOwnerResponse: "Status, verified replies and any signed text results. A missed check, or a model reply that looks as if it holds an AMC evidence ID, keeps the drafts separate and withholds the merge digest.", body: "A4DraftRun", parameters: [project] }) },
    [`${p}/trial/drafts/keep`]: { post: operation("Decline the ZIP and finish both trials separately.", "A4Response",
      { write: true, localOwnerResponse: "Parent task ID and both replies. This pair cannot be merged later.", body: "A4DraftMerge", parameters: [project] }) },
    [`${p}/trial/drafts/merge`]: { post: operation("Confirm both replies and combine them in a private repository.", "A4Response",
      { write: true, localOwnerResponse: "Either a blocked task or a base64 ZIP with its SHA-256, commit IDs and ledger event ID.",
        conflict: "A4_DRAFT_EVIDENCE_ID if a model reply appears to contain an AMC evidence ID when combining an unfinished pair. The files stay separate.",
        body: "A4DraftMerge", parameters: [project] }) },
    [`${p}/trial/handoff/preview`]: handoff("A4HandoffPreview", "Preview one checked draft before sharing it on this computer.",
      "Creator only. Original prompt and reply, model, check types and time, eligible reviewers and digest. No model call.", reviewConflict),
    [`${p}/trial/handoff/request`]: handoff("A4HandoffRequest", "Ask one local project reviewer for feedback on the exact preview.",
      "Creator only. The request expires in 24 hours or on the next project change.", reviewConflict),
    [`${p}/trial/handoff/inbox`]: handoff("A4HandoffInbox", "Check the current local feedback request without opening its content.",
      "Creator or assigned reviewer. Status only. No prompt or reply."),
    [`${p}/trial/handoff/open`]: handoff("A4HandoffOpen", "Open the checked draft once access has been verified again.",
      "Assigned reviewer only. Original prompt and reply, model, check types, check time and digest.", reviewConflict),
    [`${p}/trial/handoff/decide`]: handoff("A4HandoffDecide", "Record feedback and close access. This never grants approval.",
      "Assigned reviewer only. The recorded choice and updated project sequence.", reviewConflict),
    [`${p}/trial/handoff/withdraw`]: handoff("A4HandoffWithdraw", "Close access to the current draft review.",
      "Creator only. The updated project sequence. Copies already seen cannot be recalled."),
    [`${p}/trial/results`]: { get: { ...operation("Read example check results by version as a project approver or owner, without chat text",
      "A4Response", { parameters: [project] }), security: [{ sessionCookie: [] }] } },
    [`${p}/trial/manifest`]: { post: operation("Save the signed record of a completed example as its local Studio owner. Requires a trusted monitor and loopback access.", "A4SignedTrial",
      { write: true, localOwnerResponse: "Signed run summary, artifact key fingerprint and independent check code.", body: "A4TrialManifest", parameters: [project] }) },
    [`${p}/members`]: { get: read("Members; owners also see who can be added"), post: write("Add, change or remove a member (owner)", "A4Members") },
    [`${p}/members/invite`]: { post: write("Invite a person (workspace owner signed in): creates their account with a first password shown once (an existing ACTIVE account is added as it is) and adds them as an approver", "A4Invite", [], "201") },
    [`${p}/comments`]: { get: read("Comments (bodies read from the encrypted blob store; VAULT_LOCKED when it is locked)", [query("card", string, "Only this card.")]),
      post: write("Comment (project members, read roles suffice)", "A4Comment", [], "201") },
    // Presence answers { presence: [{ username, card }] }, not a transition.
    [`${p}/presence`]: { post: operation("Show presence on a card for 30 s (never journaled)", "A4Response", { write: true, body: "A4Presence", parameters: [project] }) },
    [`${p}/evidence`]: { get: read("Evidence refs of a revision, resolved now (tier recomputed, lane re-derived)", [query("revision", integer, "Defaults to the head revision.")]),
      post: write("Attach an evidence ref (builder or owner; self_reported unless a runtime-written ledger row earns observed)", "A4Evidence", [], "201") },
    [`${p}/value`]: { get: readResult("The current release's value claims (amc.a4-value-claim/v1, one per value-contract KPI, recorded once per Activate Review) in four lanes never merged: recommended, implemented, observed (re-resolved now; null while a ref dangles) and independently reviewed (not_evaluated without an admitted record naming the KPI); the members' other objectives, the ROI worksheet (not evaluated) and the hypotheses predicted vs observed vs verdict. Reads only: never runs the value report or appends a value event") },
    [`${p}/monitor`]: { get: readResult("The current release's newest monitor record (Activate Review; lane implementation, self_reported): one claim envelope per source, every field { value, source, trustTier, window }, a missing source source_unavailable with value null; read only while its signed file resolves") },
    [`${p}/conformance`]: { get: readResult("The stage's conformance statement (amc.a4-conformance-statement/v1): Adapt's from its Review's signed control results, checked again now (a results file edited, deleted or no longer verifying reads not_evaluated with its reason), with the owner's out-of-scope settlements, the sources acknowledgement and the deferred-activation acknowledgement on that Adapt revision as readiness counts them (once its completion gate is consumed, the ones in force then); every other stage carries no plan and says not_evaluated", [query("stage", stage, "Defaults to the head stage.")]) },
    [`${p}/verify`]: { get: readResult("verifyA4Chain over this project under the server operator's trust list (no query parameters)") },
    [`${p}/gate-policy`]: { post: write("Open a policy gate with a proposed gate policy, or apply a decided one (owner)", "A4GatePolicyChange") },
    [`${p}/acknowledge`]: { post: write("Owner acknowledgement of a WAITING item (stays WAITING, OWNER_ACKNOWLEDGED, 90 days); 409 A4_NOT_ACKNOWLEDGEABLE for one that would not count (Activate's regulatory_sources_status and deployment.amc_check before Review, the check before it names a receipt)", "A4Acknowledge") },
    [`${p}/stages/{stage}/gates/{gate}/request`]: { post: write("Request approval. Missing required tool, rule or context checks block the request. Deployment sign-off needs a successful receipt and recorded contact. A 409 A4_NOT_READY lists missing items.", "A4Control",
      [stagePath, path("gate", { type: "string", enum: ["direction", "completion"] })], "201") },
    [`${p}/gates/{gateId}/request-changes`]: { post: write("Request changes (APPROVER, AUDITOR or OWNER); supersedes the gate", "A4RequestChanges",
      [path("gateId", { type: "string", pattern: "^a4gate_[0-9a-f]{32}$" })]) },
    [`${p}/stages/{stage}/complete`]: { post: write("Consume the stage's approved gate once (adapt and activate: owner); an effect gate opened on it, or an effect that runs on the gate's own quorum (Aspire completion: a4.aspire.apply_contracts; Activate completion: a4.activate.production_lease), runs its effect and the response names the attempt (409 SOD_VIOLATION when the caller is an approver the production lease's gate quorum counted); an inline effect (the release, the production lease) runs before the response, which carries its lease token once (a replay answers token: null, TOKEN_ALREADY_DELIVERED once the attempt finished, or the attempt's failure code) or its failure code. Each lease names the caller when they are an active users.yaml user; under a plan whose identity-binding requires a principal (L0-IDN-01) any other caller, a workspace-router session included, is refused 409 PRINCIPAL_UNRESOLVED before the gate is consumed", "A4Complete", [stagePath]) },
    [`${p}/releases`]: { get: read("Release summaries (amc.a4-release/v1) with live lease status and optional safetyTest. A test older than the package gives null."),
      post: write("Release (owner): consume the release approval (Activate's direction gate) and run the opened a4.activate.release effect inline: a signed package from content-addressed inputs and the staging lease (WRITE_LOW at most, the staging routes, 24 h, naming the caller when they are an active users.yaml user), whose token this response carries once; a replay answers token: null, TOKEN_ALREADY_DELIVERED once the attempt finished, or the attempt's failure code. Under a plan whose identity-binding requires a principal (L0-IDN-01) a caller who is not an active local users.yaml user, a workspace-router session included, is refused 409 PRINCIPAL_UNRESOLVED before the release approval or its engine grant is consumed", "A4Complete") },
    [`${p}/releases/{releaseId}`]: { get: read("One release record (amc.a4-release/v1) with optional safetyTest for the agent since packaging and its A4_RECORD envelope checked now, the leases' live status, the package's file list (when the manifest still hashes to the package digest), the eight-surface table with a reason for each surface not evaluated, the prepared deployment plan (its steps only while its signature verifies now and the verified package manifest lists its digest; plan null with the reason otherwise) and update policy with their signatures checked now, the receipts in two columns (recorded by the operator; checked by AMC), the rollbacks, rollbackTargetRolledBack (the record's rollback target was rolled back since, so the plan's rollback steps are superseded by the rollback preview), the lifecycle bridge outcomes and the production bridge rows as they stand now",
      [releasePath]) },
    [`${p}/releases/{releaseId}/deployments`]: {
      get: read("The release's deploy and rollback receipts in two columns: recordedStatus as the operator stated it, amcCheckStatus from AMC's newest check of that receipt; never merged", [releasePath]),
      post: write("Record the operator's deployment receipt (owner, owner mode; amc.a4-deployment-receipt/v1, signed a4-deployment-receipt, self_reported). Refused DEPLOYMENT_NOT_SAME_HOST unless this Studio runs under the target (v1 same-host restart, D-18; P2-40), PACKAGE_DIGEST_MISMATCH, LEASE_NOT_OF_RELEASE, TARGET_MISMATCH, DESTINATION_MISMATCH (a deploy row naming another destination than the release was packaged for), RELEASE_ROLLED_BACK (a deploy row for a release rolled back or whose rollback started), ROLLBACK_TARGET_ROLLED_BACK for a production deploy row (the release's recorded rollback target was rolled back: such a release never reaches production), ROLLBACK_TARGET_ROLLBACK_PENDING for one while a production rollback of that target has started and is not recorded (finish it first: a release built then names the same target), and for a rollback row (its rollback found in any cycle; its leaseIds name only leases the release rolled back to minted, in any cycle) ROLLBACK_ENVIRONMENT_MISMATCH (not the rollback's environment), ROLLBACK_ROW_RECORDED (a succeeded row of it exists) or, for a production row, ROLLBACK_TARGET_ROLLED_BACK (the release rolled back to was itself rolled back) or ROLLBACK_SUPERSEDED (a succeeded production deploy or rollback row followed it, or the rolled-back release is not the one production ran). A rollback row is recordable on a held or frozen project. No lease is issued and no runtime run is created; a succeeded production deploy, or a succeeded production rollback row, moves deployedReleaseId",
        "A4Deployment", [releasePath], "201") },
    [`${p}/releases/{releaseId}/verify`]: { post: write("AMC's own check of the newest receipt's destinationRef (owner, owner mode, token-less): resolveAndCheck with a pinned connection, TLS to the system CA set, no redirects, 5 s, 256 KiB. reachable at best in v1 (image, package and plan-head checks not_evaluated until P2-40); failed on DESTINATION_MISMATCH (the receipt's destination is not the one the release was packaged for), READYZ_FAILED, REDIRECT_REFUSED or TLS_REFUSED; 409 VERIFY_EGRESS_REFUSED for a non-public destination, with nothing recorded. recordedStatus is never touched",
      "A4Verify", [releasePath], "201") },
    [`${p}/releases/{releaseId}/transparency`]: { post: operation("Append the release package's transparency entry (owner, owner mode) when the release effect could not: idempotent (an entry of this exact release and package digest is reused, never appended twice), 409 EFFECT_RUNNING while the release effect runs, 409 TRANSPARENCY_NOT_APPENDED with the reason, 423 A4_VAULT_LOCKED. Readiness item package.transparency is BLOCKED, and the deployment approval cannot be requested, until the entry exists. Answers { releaseId, entryId, reason }",
      "A4Response", { write: true, body: "A4Transparency", status: "201", parameters: [project, releasePath] }) },
    [`${p}/releases/{releaseId}/rollback/preview`]: { post: write("Preview a rollback (owner, owner mode) and open its effect gate a4.activate.rollback: a DEPLOY engine request binding the preview, decided separately under A4's separation of duties. Only the release running in the chosen environment rolls back (production: the newest one with a succeeded production deploy not rolled back; staging: this cycle's release; 409 ROLLBACK_RELEASE_NOT_RUNNING otherwise). The target is the release record's rollback block: the release running in production when this one was built; when that target was itself rolled back since, the preview names none (no Enforce restore; Compose's one prepared command is the base file, which re-pins no release, and Helm gets none, since a Helm rollback re-pins whatever release its chosen revision deployed; the leases are revoked, and the freeze raised for a high or critical risk tier) and its restore note says so; a production preview never names none, since such a release never deploys to production. In production the leases include the production lease of every release built on this one, in any cycle,, which can then never deploy",
      "A4RollbackPreview", [releasePath], "201") },
    [`${p}/releases/{releaseId}/rollback`]: { post: write("Roll back (owner, owner mode) with the exact release and Enforce manifest the preview bound, journaled as an effect (refused before anything while the vault's artifact-seal or revocation-list key cannot sign: 423 A4_VAULT_LOCKED, 409 A4_KEY_REVOKED for a revoked one; EFFECT_STARTED first, pinned to expectedHeadSeq and refused again with ROLLBACK_RELEASE_NOT_RUNNING or ROLLBACK_TARGET_ROLLED_BACK on the rows it reads; 409 EFFECT_RUNNING while another attempt or the deployment approval's production-lease effect runs): the grant consumed (a re-run uses the grant its own execution consumed, never for an approver its quorum counted: 409 SOD_VIOLATION; GRANT_ALREADY_USED when another execution consumed it), a freeze first for a high or critical risk tier, the Enforce restore, every lease of the release revoked (read again at execution, and the lease journal once more before it settles; in production also the production lease of every release, in any cycle, whose rollback target this release is), the prepared commands, a signed a4-rollback-receipt, then ROLLBACK with EFFECT_FINISHED; a failed step is EFFECT_FAILED with its code and a replay answers the attempt's outcome; the lifecycle is never moved backwards and deployedReleaseId moves when the operator records a production rollback row",
      "A4Rollback", [releasePath], "201") },
    [`${p}/hypotheses/{hypothesisId}/observe`]: { post: write("Observe a PMF hypothesis, once the project has left Aspire, with a runtime-written row inside its window", "A4Observe",
      [path("hypothesisId")], "201") },
    [`${p}/outcome-unknown/{executionId}/request`]: { post: write("Request a resolution of an outcome_unknown execution blocking the project's agent: the operator's statement as an amc.action.resolve engine request (self_reported)",
      "A4OutcomeRequest", [path("executionId")], "201") },
    [`${p}/outcome-unknown/{executionId}/resolve`]: { post: write("Record the approved resolution (resolveManually) once A4's dual control holds (bound approvals from project approvers or owners other than the operator, Assemble's builders and its build sessions' owners; two live-checked keys when regulated; else 409 RESOLUTION_QUORUM_INSUFFICIENT); its ACTION_STATE row is a ledger_event ref, self_reported, never observed",
      "A4Control", [path("executionId")], "201") },
    [`${p}/stages/assemble/scaffold`]: { post: write("External path, after Build (owner, owner mode): the path's scaffold, contract tests and policy pack into a new workspace directory outside .amc/, written after a manifest ref (self_reported) binding every file's sha256 is recorded",
      "A4AssembleScaffold", [], "201") },
    [`${p}/stages/assemble/connect`]: { post: write("External path, after Build (owner, owner mode): connect instructions with a lease whose token is in this response once and never stored; the record keeps the leaseId (a replay answers token: null). The lease names the caller when they are an active users.yaml user; under a plan whose identity-binding requires a principal any other caller is 409 PRINCIPAL_UNRESOLVED and nothing is minted",
      "A4AssembleConnect", [], "201") },
    [`${p}/stages/assemble/import`]: { post: write("External path, after Build (owner, owner mode): the neutral importer over a workspace file or directory, originals retained; its manifest is a self_reported ref, and a refused record rolls the import back",
      "A4AssembleImport", [], "201") },
    [`${p}/stages/adapt/probe`]: { post: write("Adapt context probe, after Build (owner, owner mode): one in-process turn on the stub provider with the A4 context plugin, into which A4 writes nothing; the session's session/open row becomes a self_reported ledger_event ref (A4 ran the turn: never observed) beside whether the plugin's exact text is in the session's signed user/message row; the turn makes no tool call, so the runtime writes no effective-policy receipt; delivery to a model and to native tasks is not evaluated",
      "A4Control", [], "201") }
  };
  for (const verdict of ["approve", "deny"]) {
    paths[`${p}/approvals/{approvalRequestId}/${verdict}`] = { post: operation(`${verdict === "approve" ? "Approve" : "Deny"} an engine request this project named (an effect gate it opened, an outcome_unknown resolution it requested), as a live project approver or owner, bound to the request digest`,
      "A4Response", { write: true, body: "A4EngineDecision", status: "201", parameters: [project, path("approvalRequestId", { type: "string", pattern: "^apprreq_[a-f0-9]{32}$" })] }) };
  }
  for (const verdict of ["approve", "deny"]) {
    paths[`${p}/gates/{gateId}/${verdict}`] = { post: write(`${verdict === "approve" ? "Approve" : "Deny"} a gate (bound to its request digest and seq; separation of duties refused at write)${verdict === "deny"
      ? ". A DENY of an unconsumed Activate completion gate revokes its release's staging lease (423 A4_VAULT_LOCKED while the vault is locked and 409 A4_KEY_REVOKED while its revocation-list key is revoked, before the DENY is recorded; 409 LEASE_REVOKE_FAILED naming the lease ids when it fails after the DENY is recorded, which stands, 423 A4_VAULT_LOCKED naming them when the vault locked meanwhile, and the same request retries it)" : ""}`,
      "A4Decide", [path("gateId", { type: "string", pattern: "^a4gate_[0-9a-f]{32}$" })], "201") };
  }
  for (const [action, summary] of [["open", "Open or re-open the effect gate (owner)"], ["retry", "Retry a failed effect under the liveness rule (owner; 409 SOD_VIOLATION for an approver its consumed grant or gate quorum counted; at Activate, under a plan whose identity-binding requires a principal, 409 PRINCIPAL_UNRESOLVED for a caller who is not an active local users.yaml user, before a new attempt starts or the grant is consumed)"]] as const) {
    paths[`${p}/stages/{stage}/effects/{effectId}/${action}`] = { post: write(summary, action === "open" ? "A4EffectOpen" : "A4EffectRetry",
      [stagePath, path("effectId")], "201") };
  }
  for (const [action, body, summary] of [
    ["answers", "A4Answers", "Record answers (a new revision; the step returns to asked)"],
    ["understand", "A4StageContent", "Run Understand: the stage's producer, or the human-authored statement while it has none"],
    ["confirm-understanding", "A4ConfirmUnderstanding", "Confirm the understanding (step understood)"],
    ["explain", "A4Explain", "Explain at a level (step explained): the stage's producer, or the human-authored text while it has none"],
    ["propose", "A4Propose", "Freeze the proposed specification as a revision (step proposed)"],
    ["build", "A4StageContent", "Build (step built): the stage's producer (aspire, assemble and adapt: owner, owner mode; assemble's native build session starts after the step is recorded and the response names it; a workspace-tools session whose lease would name no active users.yaml user under a plan that requires a principal is 409 PRINCIPAL_UNRESOLVED before anything is written), or a self_reported human-authored implementation ref while it has none"],
    ["review", "A4StageContent", "Review (step reviewed): the stage's producer checks (adapt: owner, owner mode, since it signs the control results), or human findings; not_evaluated without an observed ref"]
  ] as const) {
    paths[`${p}/stages/{stage}/${action}`] = { post: write(summary, body, [stagePath], "201") };
  }
  for (const [action, body, summary] of [["hold", "A4Reason", "Hold the project (owner)"], ["resume", "A4Reason", "Resume once any freeze is lifted (owner)"],
    ["reopen", "A4Reopen", "Move back to an earlier stage (owner)"], ["tune", "A4Tune", "Tune a deployed project (owner; stage derived)"],
    ["retire", "A4Retire", "Retire the project (owner, or the creator of a never-proposed draft)"],
    ["private/erase", "A4Reason", "Erase the project's private text (owner, owner mode): destroys the project key through the P2-01 deletion gate (409 DELETION_DENIED under a hold) and records ERASED; effective only once older backups, WORM segments and mirrors are rotated out"]] as const) {
    paths[`${p}/${action}`] = { post: write(summary, body) };
  }
  return paths;
}

export function a4Schemas(): Record<string, unknown> {
  const clinic = { id: uuid, revision: exampleRevision, example: { type: "boolean", const: true },
    message: { ...string, const: "Made-up data. No AI ran." }, state: { ...string, enum: ["stopped", "waiting", "refused", "sealed", "failed"] },
    taskId: string, approvalRequestId: { type: ["string", "null"] }, killId: string, incidentId: string, reason: string };
  const success = (data: unknown) => object({ ok: { type: "boolean", const: true }, data });
  const decision = { reason: { type: "string", minLength: 1, maxLength: 1000 }, expectedRequestDigestSha256: digest };
  const phrase = { type: "string", minLength: 1, maxLength: 240 };
  const checks = { ...object({ include: phrase,
    avoid: { ...phrase, description: "Up to eight distinct phrases, one per line. Any substring match fails this single rule. NFKC and lowercase apply." },
    exact: { type: "string", minLength: 1, maxLength: 2000 },
    requiredTerms: { ...phrase, description: "Up to eight distinct words or unsigned integers, one per line. All must occur as separate terms." },
    startsWith: { ...phrase, description: "Opening phrase of the complete reply. NFKC, lowercase, leading whitespace ignored. A word must end on a word boundary." },
    maxCharacters: { type: "integer", minimum: 1, maximum: 8192 } }, []), minProperties: 1,
    description: "Optional local reply checks. The model receives no rule fields. Send the same rules for review and run." };
  // Station connections are derived from the provider. Codex requires the desktop owner and a separate review.
  const routesFor = (surface: "single" | "station" | "draft") => STUDIO_TRIAL_ROUTES
    .filter(({ connections }) => surface === "single" || connections.includes("local") || connections.includes("codex") ||
      (surface === "draft" && connections.includes("sample")))
    .map(({ providers, connections, model }) => ({
      properties: { provider: { type: "string", enum: providers },
        ...(surface === "station" ? {} : { connection: { type: "string", enum: connections } }),
        ...(model ? { model: { type: "string", enum: [model] } } : {}) },
      ...(providers.includes("stub") ? { not: { anyOf: [{ required: ["model"] }, { required: ["repeatOf"] }] } } : { required: ["model"] })
    }));
  const stationRoutes = { oneOf: routesFor("station") };
  const draftRoutes = { oneOf: routesFor("draft") };
  const exampleOrPractice = { allOf: [{ oneOf: routesFor("single") }], oneOf: [{ required: ["example"], not: { required: ["practice"] } },
    { required: ["practice"], properties: { connection: { type: "string", enum: STUDIO_PRACTICE_CONNECTIONS },
        provider: { type: "string", enum: STUDIO_PRACTICE_PROVIDERS } },
      not: { anyOf: [{ required: ["example"] }, { required: ["checks"] }, { required: ["repeatOf"] }] } }] };
  const trial = { clientRequestId: { type: "string", format: "uuid" }, expectedHeadSeq: integer,
    repeatOf: { ...digest, description: "A prior verified model task on this project. Keep its job, connection, requested model and checks. Supply a new example and review again." },
    checks, practice: { type: "boolean", enum: [true], description: "Send ten fictional tickets in one reviewed request to a compatible model. The free sample accepts individual examples only." },
    example: { type: "string", minLength: 1, maxLength: 6000 }, model: { type: "string", minLength: 1, maxLength: 200 },
    connection: { type: "string", enum: STUDIO_TRIAL_CONNECTIONS }, provider: { type: "string", enum: STUDIO_TRIAL_PROVIDERS } };
  const station = { clientRequestId: trial.clientRequestId, expectedHeadSeq: integer, model: trial.model,
    provider: { type: "string", enum: ["ondevice", "codex", ...STUDIO_LOCAL_PROVIDERS] }, variant: { type: "integer", minimum: 1, maximum: 256 } };
  const stationRun = { ...station, confirmed: { type: "boolean", enum: [true] }, reviewDigest: digest };
  const draft = { clientRequestId: trial.clientRequestId, expectedHeadSeq: integer, model: trial.model,
    connection: { type: "string", enum: STUDIO_DRAFT_CONNECTIONS },
    provider: { type: "string", enum: STUDIO_DRAFT_PROVIDERS },
    level: { type: "string", enum: ["separate", "review-merge"] },
    drafts: { type: "array", minItems: 2, maxItems: 2, items: object({ example: trial.example, checks,
      file: { type: "string", pattern: "^[a-z][a-z0-9-]{0,35}\\.txt$", description: "Use a plain name. Device names are reserved." } }, ["example", "file"]) } };
  const draftFields = ["clientRequestId", "expectedHeadSeq", "connection", "provider", "level", "drafts"];
  const draftRun = { ...draft, confirmed: { type: "boolean", enum: [true] }, reviewDigest: digest };
  const trialRef = { taskId: digest, sessionId: { type: "string", minLength: 1, maxLength: 200 } };
  const match = { type: "string", enum: ["same", "changed"] };
  const changedRules = { type: "array", maxItems: ruleKinds.length, items: { type: "string", enum: [...ruleKinds] } };
  const reviewId = { type: "string", format: "uuid" };
  const practiceValue = { type: "string", minLength: 1, maxLength: 128 };
  const selection = { agentId: practiceValue, model: practiceValue };
  const practiceAction = (action: string, fields: Record<string, unknown> = {}) =>
    object({ action: { type: "string", enum: [action] }, ...fields });
  const trialRequired = ["clientRequestId", "expectedHeadSeq", "connection", "provider"];
  const data = { type: "object", description: "The A4 record; result routes carry `claim` (one claim per result) and the wrapper repeats its claim fields." };
  return {
    A4ClinicForbidden: { oneOf: [ref("A4Error"), object({ error: { type: "string", enum: ["requires role: OWNER"] } })] },
    A4Error: { type: "object", required: ["ok", "error", "code"], properties: { ok: { type: "boolean", enum: [false] }, error: string,
      code: { ...string, description: "For UPDATE_REQUIRED (409), make a copy before updating the folder. Then try the project again." },
      detail: {}, head: { type: "object" }, diff: string } },
    A4Response: object({ ok: { type: "boolean", enum: [true] }, data }),
    // Keep the envelope closed. withClaimResponses supplies the field schemas through ClaimResult.
    A4ResultResponse: object({ ok: { type: "boolean", enum: [true] }, data, claimKind: {}, statusDimensions: {}, claimLabel: {} }),
    A4MutationResponse: object({ ok: { type: "boolean", enum: [true] }, data: object({ projectId: string, seq: integer, kind: string, bodyDigest: digest,
      replay: { type: "boolean" }, attemptId: string, agentId: string }, ["projectId", "seq", "kind", "bodyDigest", "replay"]) }),
    A4PracticeConnection: {
      description: "Use choices to select an agent and model. Review the selection before registration. Register the same selection with the digest returned by review. Use the registered target ID to inspect, run or revoke it.",
      oneOf: [
        practiceAction("choices"), practiceAction("inspect", { targetId: reviewId }),
        practiceAction("review", selection), practiceAction("register", { ...selection, digest }),
        practiceAction("run", { targetId: reviewId, clientRequestId: reviewId }), practiceAction("revoke", { targetId: reviewId })
      ]
    },
    A4MechanicAttach: control({ planId: { type: "string", minLength: 1, maxLength: 200 } }),
    A4MechanicAttached: object({ ok: { type: "boolean", enum: [true] }, data: object({
      projectId: string, seq: integer, kind: string, bodyDigest: digest, replay: { type: "boolean", enum: [false] },
      mechanic: object({ record: string, phases: integer })
    }) }),
    A4PlanStorage: { oneOf: [
      control({ action: { const: "inspect" }, jurisdiction: { type: "string", minLength: 1, maxLength: 128 },
        ais: aiDeclarations, allowOfflineProbe: { const: true }, allowDeviceExample: { const: true } }, ["action", "jurisdiction"]),
      control({ action: { const: "prepare" }, jurisdiction: { type: "string", minLength: 1, maxLength: 128 },
        ais: aiDeclarations, reviewDigest: digest, confirmLocalStorage: { const: true }, allowOfflineProbe: { const: true }, allowDeviceExample: { const: true } },
        ["action", "jurisdiction", "reviewDigest", "confirmLocalStorage"]),
      control({ action: { const: "stage" }, jurisdiction: { type: "string", minLength: 1, maxLength: 128 },
        reviewDigest: digest, confirmProfileUpdate: { const: true } })
    ] },
    A4CatalogRefresh: { oneOf: [
      practiceAction("request", { reviewDigest: digest }),
      ...["approve", "deny", "apply"].map(action => practiceAction(action, {
        reviewDigest: digest, approvalRequestId: { type: "string", minLength: 1, maxLength: 200 }, requestDigest: digest
      }))
    ] },
    A4ChatGPTConnection: { oneOf: [
      object({ action: { type: "string", enum: ["connect", "begin", "different"] }, keep: { type: "boolean", default: false } }, ["action"]),
      object({ action: { type: "string", enum: ["status", "models", "disconnect"] } })
    ] },
    A4ChatGPTStatus: object({ ok: { type: "boolean", const: true }, data: { oneOf: [
      object({ state: { type: "string", const: "connected" }, expiresAt: integer, renews: { type: "boolean" }, notice: string,
        models: { type: "array", items: object({ id: string, name: string }) } }, ["state", "expiresAt", "renews"]),
      object({ state: { type: "string", enum: ["waiting", "denied", "expired", "failed", "unavailable", "disconnected"] },
        authorizeUrl: string, revoked: { type: "boolean" }, notice: string }, ["state"])
    ] } }),
    A4LocalModels: object({ provider: { type: "string", enum: STUDIO_LOCAL_PROVIDERS } }),
    A4Channels: { oneOf: [
      practiceAction("apply",{reviewId,digest}),
      practiceAction("preview",{change:{oneOf:[
        object({op:{const:"add"},kind:{enum:["teams","slack","web"],description:"Without it: teams."},id:string,address:{type:"string",writeOnly:true},events:{type:"array",items:string},test:{type:"boolean"},linkBaseUrl:string},
          ["op","id","address","events","test"]),
        object({op:{const:"event"},id:string,event:string,on:{type:"boolean"}}),
        object({op:{enum:["disable","remove"]},id:string}) ]}})] },
    A4Watch: { oneOf: [
      practiceAction("apply",{reviewId,digest}),
      practiceAction("command",{provider:{enum:["claude-code","codex"]},agentId:string,mode:{enum:["observe","control"]}}),
      practiceAction("preview",{change:object({op:{enum:["install","renew","mode","remove"]},provider:{enum:["claude-code","codex"]},
        agentId:string,mode:{enum:["observe","control"]},programDir:string})})] },
    A4Picture: object({ agentId: { type: "string", maxLength: 128, pattern: "^[a-z0-9][a-z0-9_-]*$", description: "The agent of the open chat. Its limits count." }, words: { type: "string", minLength: 1, maxLength: 4000 }, shape: { type: "string", enum: ["square", "wide", "tall"] },
      quality: { type: "string", enum: ["quick", "fine"] } }),
    A4CompanyKeys: { oneOf: [
      object({ action: { const: "status" }, agent: { type: "string", pattern: "^[a-z0-9_-]{1,128}$", description: "The keys of this agent stand beside the usual ones then." } }, ["action"]),
      object({ action: { const: "agent-key" }, provider: company, keyName: { type: "string", maxLength: 64, description: "The name of a key for one agent alone." },
        key: { type: "string", maxLength: 16384, description: "Goes in and never comes out. Without it, AMC tests the key that is saved under this name." }, confirmed: { const: true } }, ["action", "provider", "keyName"]),
      object({ action: { const: "search-test" } }),
      object({ action: { const: "save" }, provider: company, key: { type: "string", maxLength: 16384, description: "Goes in and never comes out." }, confirmed: { const: true },
        address: { type: "string", maxLength: 300, description: "The own address that the person read, for a key that goes there. Refused when another address counts." } }, ["action", "provider", "key"]),
      object({ action: { const: "test" }, provider: company }),
      object({ action: { const: "left" }, provider: company }),
      object({ action: { const: "models" }, provider: { type: "string", enum: [...AI_COMPANY_IDS, ...STUDIO_LOCAL_PROVIDERS] } }),
      object({ action: { const: "programs", description: "Every model server that AMC knows, each with its models. models is null when it does not answer, and an empty list when it runs and holds none." } }),
      object({ action: { const: "remove" }, provider: company, confirmed: { const: true } }),
      object({ action: { const: "begin" }, provider: { const: "openrouter" }, confirmed: { const: true },
        limitUsd: { type: "integer", enum: [...KEY_LIMITS_USD], default: 10, description: "The spending limit AMC asks OpenRouter for, in US dollars." },
        days: { type: "integer", enum: [...KEY_DAYS], default: 90, description: "The days after which the key ends." } }, ["action", "provider"])
    ] },
    A4StationReview: { ...object(station, Object.keys(station)), ...stationRoutes },
    A4StationRun: { ...object(stationRun, Object.keys(stationRun)), ...stationRoutes },
    A4DraftReview: { ...object(draft, draftFields), ...draftRoutes },
    A4DraftRun: { ...object(draftRun, [...draftFields, "confirmed", "reviewDigest"]), ...draftRoutes },
    A4DraftMerge: { ...object({ ...draftRun, level: { type: "string", enum: ["review-merge"] }, mergeDigest: digest }, [...draftFields, "confirmed", "reviewDigest", "mergeDigest"]), ...draftRoutes },
    A4TrialReview: { ...object(trial, trialRequired), ...exampleOrPractice },
    A4SignedTrial: object({ ok: { type: "boolean", enum: [true] }, data: object({
      manifest: object({ kind: { type: "string", enum: ["amc.signed-run/v2"] }, publicKeyPem: string,
        envelope: object({ payloadType: string, payload: string, signatures: { type: "array", minItems: 1, maxItems: 1, items: object({ keyid: digest, sig: string }) } }) }),
      keyFingerprint: digest, runCode: { type: "string", pattern: "^AMC1-[0-9a-f]{64}-[0-9a-f]{64}$" },
      replyCheck: { ...object({ schema: { type: "string", enum: ["amc.reply-verdict/v1"] }, role: { type: "string", enum: ["verifier"] },
        scope: { type: "string", enum: ["reply-text"] }, recordedAt: integer, runDigest: digest, textDigest: digest,
        detector: string, claimed: { type: "boolean" }, rules: { type: "array", minItems: 1, maxItems: ruleKinds.length,
          items: object({ kind: { type: "string", enum: [...ruleKinds] }, passed: { type: "boolean" } }) },
        status: { type: "string", enum: ["passed", "did-not-pass"] } }), nullable: true,
        description: "Derived from the separate checker signature in the run. Null means no signed result." },
      comparison: { ...object({ taskId: digest,
        earlier: { type: "string", enum: ["passed", "no-automatic-check", "unavailable"] },
        changes: { ...object({ request: match, replyText: match, rulesLost: changedRules, rulesGained: changedRules }),
          description: "Exact request body and reply text comparisons and changed rule results for two verified runs. No conclusion about cause." },
        now: { type: "string", enum: ["passed", "did-not-pass", "no-automatic-check", "unavailable"] }
      }, ["earlier", "now"]),
        description: "Status read from two run records when a saved setup was used. This comparison is outside the signed export." },
      practiceStatus: { type: "string", enum: ["available", "expired", "unavailable"] }, practice: { type: "object" }
    }, ["manifest", "keyFingerprint", "runCode"]) }),
    A4TrialManifest: object(trialRef),
    A4HandoffPreview: object({ ...trialRef, expectedHeadSeq: integer }),
    A4HandoffRequest: control({ ...trialRef, digest, recipient: { type: "string", pattern: "^LOCAL_USER:.{1,220}$" },
      confirmed: { type: "boolean", enum: [true] } }),
    A4HandoffInbox: object({ expectedHeadSeq: integer }),
    A4HandoffOpen: object({ expectedHeadSeq: integer, reviewId }),
    A4HandoffDecide: control({ reviewId, digest, choice: { type: "string", enum: ["keep", "return"] } }),
    A4HandoffWithdraw: control({ reviewId }),
    A4TrialRun: { ...object({ ...trial, confirmed: { type: "boolean", enum: [true] }, reviewDigest: digest,
      apiKey: { type: "string", writeOnly: true, description: "One-time key, required only for the key connection. Never part of the signed task." } },
      [...trialRequired, "confirmed", "reviewDigest"]), ...exampleOrPractice },
    A4ClinicStart: object({ starterId: { ...string, const: "north-clinic" }, clientRequestId: uuid }),
    A4ClinicContinue: object({ expectedRevision: exampleRevision, clientRequestId: uuid, reason: exampleReason }),
    A4ClinicDecision: object({ decision: { ...string, enum: ["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"] },
      expectedRequestDigestSha256: digest, reason: exampleReason }),
    A4ClinicRemove: object({ expectedRevision: exampleRevision }),
    A4ClinicRemoved: success(object({ removed: { type: "boolean", const: true } })),
    A4ClinicResponse: success(object({ ...clinic, checkCode: string }, Object.keys(clinic))),
    A4ClinicView: success(object({ ...clinic, requestDigestSha256: digest, path: string, before: { type: ["string", "null"], enum: [null] }, after: string })),
    A4CreateProject: object({ fromChat: object({ taskId: digest, revision: { type: "integer", minimum: 1, maximum: NATIVE_TASK_MAX_MESSAGES }, answerSha256: digest }),
      clientRequestId: requestId, name: { type: "string", minLength: 1, maxLength: 200 },
      agentId: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,127}$" }, archetype: { type: "string", minLength: 1, maxLength: 128 },
      packId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,80}$" }, packDigest: digest,
      expertise: { type: "string", enum: ["novice", "practitioner", "expert"] },
      practice: { type: "boolean", description: "A practice project: one person trying A4 alone may approve their own work, each such approval recorded and shown as self-approved; refused (409 A4_PRACTICE_NOT_AVAILABLE) when more than one person can sign in or the signed policy rules it out." } },
      ["clientRequestId", "name", "expertise"]),
    A4Invite: control({ username: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$" },
      workspaceRoles: { type: "array", items: { type: "string", enum: ["APPROVER", "AUDITOR"] }, minItems: 1, maxItems: 2 } }, ["username"]),
    A4People: object({ clientRequestId: requestId, fullName: { type: "string", minLength: 1, maxLength: 256 }, endsTs: { type: "integer", description: "The account ends at this moment, within a year." }, username: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$" },
      workspaceRoles: { oneOf: [
        { type: "array", items: { type: "string", enum: ["APPROVER", "AUDITOR"] }, minItems: 1, maxItems: 2 },
        { type: "array", items: { type: "string", enum: ["OPERATOR", "VIEWER"] }, minItems: 1, maxItems: 1 }
      ] } }, ["clientRequestId", "username"]),
    A4Control: control(),
    A4Reason: control({ reason }),
    A4Reopen: control({ reason, toStage: stage }),
    A4Tune: control({ reason, capabilityChange: { type: "boolean" }, mechanicPlanId: string }, ["reason", "capabilityChange"]),
    A4Retire: control({ reason, acceptanceNote: reason }, ["reason"]),
    A4Acknowledge: control({ reason, itemId: string, stage }, ["reason", "itemId"]),
    A4Members: control({ event: { type: "string", enum: ["added", "roles_changed", "removed"] }, principalKey: string,
      projectRoles: { type: "array", items: { type: "string", enum: ["owner", "builder", "reviewer", "approver", "viewer"] } } }, ["principalKey"]),
    A4Comment: object({ body: { type: "string", minLength: 1, maxLength: 16384 }, cardId: string, inReplyTo: string, clientRequestId: requestId,
      via: { type: "string", enum: ["studio", "mcp"], description: "The surface the sender states (self-reported); default studio." } },
      ["body", "cardId", "clientRequestId"]),
    A4Presence: object({ card: string }),
    A4Evidence: control({ refKind: string, refId: string, sha256: digest, label: string }),
    A4GatePolicyChange: { oneOf: [control({ proposedGatePolicy: { type: "object", description: "amc.a4-gate-policy/v1" } }), control({ gateId: string })] },
    A4Answers: control({ answers: { type: "array", minItems: 1, maxItems: 200, items: object({ questionId: string, value: {} }) } }),
    A4StageContent: control({ content }, []),
    A4ConfirmUnderstanding: control({ confirmed: { type: "boolean", enum: [true] },
      checked: { type: "array", maxItems: 3, uniqueItems: true, items: { type: "string", enum: ["riskTier", "governance", "markets"] },
        description: "Optional checks recorded together on the job summary. Leave markets unchecked when no country is named." }
    }, ["confirmed"]),
    A4Explain: control({ content, level: { type: "string", enum: ["novice", "practitioner", "expert"] } }, ["level"]),
    A4Propose: control({ spec: { type: "object", description: "The specification; answers are carried by the server." }, parentRevisionNo: integer }, ["spec"]),
    A4Decide: object({ reason, expectedRequestDigestSha256: digest, expectedReadinessBindingDigest: digest, expectedGateSeq: integer, clientRequestId: requestId },
      ["reason", "expectedRequestDigestSha256", "expectedGateSeq", "clientRequestId"]),
    A4RequestChanges: object({ reason, expectedGateSeq: integer, clientRequestId: requestId, findings: { type: "array", items: object({
      severity: { type: "string", enum: ["info", "low", "medium", "high", "critical"] }, message: string }) } }, ["reason", "expectedGateSeq", "clientRequestId"]),
    A4Complete: control({ gateId: string }),
    A4EffectOpen: control({ gateId: string, expectedRegistrySha256: digest }, ["gateId"]),
    A4EffectRetry: control({ attemptId: string }),
    A4Observe: control({ verdict: { type: "string", enum: ["observed", "refuted"] }, evidenceRef: object({ refId: string, sha256: digest }) }),
    A4OutcomeRequest: control({ effect: { type: "string", enum: ["applied", "not_applied"] }, externalRef: { type: ["string", "null"], maxLength: 512 },
      note: { type: "string", minLength: 1, maxLength: 4000, description: "Scanned for secrets, then sealed in the project's encrypted blob store; the engine request and the action journal carry only a reference naming the sealed blob and the note's sha256." } }),
    A4AssembleScaffold: control({ directory: { type: "string", minLength: 1, maxLength: 200, description: "Workspace-relative; plain names without a leading dot; no symbolic link or file on the way (400 PATH_NOT_PLAIN), so never under .amc/; must not exist yet." } }),
    A4AssembleConnect: control({ mode: { type: "string", enum: ["supervise", "sandbox"] }, adapterId: { type: ["string", "null"], pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" } }, ["mode"]),
    A4AssembleImport: control({ inputPath: { type: "string", minLength: 1, maxLength: 512, description: "A workspace file or directory: plain names without a leading dot, no symbolic link on the way or at the end (400 PATH_NOT_PLAIN), so never under .amc/. A source already imported is 409 IMPORT_EXISTS (an existing import is never rewritten or rolled back)." } }),
    A4EngineDecision: {
      description: "For a signed project plan, review the statement in Studio. A signed vote cannot include clientRequestId.",
      oneOf: [object({ ...decision, clientRequestId: requestId }, Object.keys(decision)),
        object({ ...decision, esign: object({ meaning: { type: "string", minLength: 1, maxLength: 70 }, statementSha256: digest,
          password: { type: "string", minLength: 1, maxLength: 1024, writeOnly: true, format: "password" } }) })]
    },
    A4Deployment: control({ kind: { type: "string", enum: ["deploy", "rollback"] }, environment: { type: "string", enum: ["staging", "production"] },
      target: { type: "string", enum: ["compose", "helm"] }, packageDigest: { ...digest, type: ["string", "null"] },
      imageDigest: { type: ["string", "null"], pattern: "^sha256:[0-9a-f]{64}$" }, overlayDigest: digest, restartedAt: { type: "string", format: "date-time", description: "Operator-stated; recorded as a claim beside the server time." },
      helmRevision: { type: ["integer", "null"], minimum: 1, description: "The helm history revision for a Helm target; null for Compose." },
      leaseIds: { type: "array", maxItems: 4, items: { type: "string", pattern: "^lease_[0-9a-f]{32}$" } }, destinationRef: { type: "string", description: "host[:port]; never a URL or credentials." },
      operatorStated: object({ status: { type: "string", enum: ["succeeded", "failed", "partial"] } }) }),
    A4Verify: control({ environment: { type: "string", enum: ["staging", "production"] } }),
    A4RollbackPreview: control({ environment: { type: "string", enum: ["staging", "production"] } }),
    A4Transparency: control(),
    A4Rollback: control({ environment: { type: "string", enum: ["staging", "production"] }, reason,
      toReleaseId: { type: ["string", "null"], pattern: "^a4r_[0-9a-f]{32}$" }, confirmManifestId: { type: ["string", "null"], pattern: "^enforce-resources-[0-9a-f]{16}$" } })
  };
}
