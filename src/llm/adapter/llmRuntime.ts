import { assertTrialDispatchAuthority, TrialDispatchRefused } from "../../experiments/trialDispatchAuthority.js";
/**
 * `ctx.llm` — the one path from a model request to a model response.
 *
 * THE SHAPE OF A CALL, AND WHY IT IS THIS SHAPE.
 *
 *   pin the route  →  log the request  →  resolve the credential  →  dispatch
 *                  →  stream and fold  →  log the settlement
 *
 * Each arrow is a place a naive implementation would ask the world again, and
 * each of those questions has a different answer under hot module replacement,
 * credential rotation, or a config edit. So the answers are taken ONCE and
 * carried:
 *
 *   - The ROUTE is pinned before anything durable exists. A replaced or removed
 *     adapter registration cannot reach a call that already pinned, so a header
 *     row and its settlement row always name the same adapter build.
 *   - The BYTES are minted by `prepareRequest`, which cannot produce them
 *     without first committing a signed `request/header` row naming their
 *     digest. The adapter receives them and may not rewrite them.
 *   - The CREDENTIAL is deliberately NOT pinned. It is resolved at dispatch,
 *     per request, through the P3.0 seam — that is the whole point of the seam,
 *     and hoisting it would restore the restart-to-rotate behaviour it exists to
 *     remove. It is the one thing here that must be late-bound.
 *
 * WHY THE RUNTIME RESOLVES THE CREDENTIAL AND NOT THE ADAPTER. Because "resolve
 * per request through the seam, never from `process.env`" is a rule, and the way
 * to enforce a rule is to leave the adapter no opportunity to break it: the
 * value arrives as an argument, so an adapter has nothing to read and nothing to
 * cache. The value is also never returned, never logged and never recorded — it
 * is handed to the envelope builder and to the credential guard, and nothing
 * else in this module holds it after the dispatch returns.
 *
 * WHAT A FAILURE DOES. It becomes a typed {@link LlmError} thrown from the
 * iterator AND a signed `request/failure` row, in that order of importance and
 * the opposite order of operations: the row is written first, so a consumer that
 * swallows the throw cannot make the failure disappear from the log. A 429 is
 * the worked example — it is refused before a single chunk is produced, and the
 * row records both the provider's facts and the retry verdict the route's frozen
 * policy reached.
 */
import { MANAGED_MODEL_REFUSED, MANAGED_MODEL_REFUSED_AUDIT, ManagedModelRefused, managedModelRefusal } from "../../managed/managedFloor.js";
import { loadManagedState } from "../../managed/managedPolicy.js";
import type { CredentialsService } from "../../credentials/credentialsService.js";
import { credentialRef, credentialRefName } from "../../credentials/credentialRef.js";
import { aiWords } from "../aiFailures.js";
import { KeyProgramError } from "../../credentials/keyProgram.js";
import type { RecordedCredential, RecordedResidency } from "../../session/requestOutcomeMeta.js";
import type { PreparedRequest, SessionService } from "../../session/sessionService.js";
import { LLM_FAILURE_CODE, LlmError, isLlmError, normalizeLlmFailure } from "../llmFailure.js";
import type { LlmFailure } from "../llmFailure.js";
import { isLlmStreamProtocolError } from "../streamProtocol.js";
import type { StreamChunk } from "../streamChunk.js";
import { prepareRequest } from "../request/prepareRequest.js";
import type { RequestEncoderRegistry } from "../request/requestEncoder.js";
import type { ToolSchema } from "../request/requestSpec.js";
import { LlmRouteError, type AdapterRegistry, type PinnedRoute, type VirtualRouteSelection } from "./adapterRegistry.js";
import { classifyResponseFailure } from "./responseFailure.js";
import { sessionPayloadCap } from "../../session/sessionPayloadCap.js";
import { StreamFit } from "./streamFit.js";
import { StreamRecorder } from "./streamRecorder.js";
import { AisUnreadable, keyForAgent } from "../workspaceAis.js";
import type { SettledStream } from "./streamRecorder.js";
import { fetchTransport, readBodyText } from "./transport.js";
import { dispatchWithTimeouts } from "./streamTimeouts.js";
import type { HttpTransport } from "./transport.js";
import { assertRequestCapabilities, assertRequiredCapabilities, LlmCapabilityError } from "./providerCapabilities.js";
import { LiveTextPreview, type LiveTextPreviewEvent } from "./liveTextPreview.js";
import { BUSY_AT_START, busyWords, RECORDS_BUSY, recordsBusy } from "../../ledger/recordsBusy.js";
import { NativeBudgetRefusal, reserveNativeModelBudget } from "../../budgets/nativeBudgetAdmission.js";
import { connectFailureCode } from "../../utils/connectFailure.js";
import { BudgetEvidenceIntegrityError } from "../../budgets/nativeBudgetUsage.js";
import { bindProviderToolNames, usesProviderToolNames } from "../request/providerToolNames.js";
import { ProviderToolBinding } from "./providerToolBinding.js";
import { checkEgress, EgressBlocked } from "../../residency/checkEgress.js";
import { KillSwitchDenied } from "../../runtime/killSwitch.js";
import { detectProtectedRequest } from "../../dataflow/detectors.js";
import { DataFlowRefused } from "../../dataflow/purposePolicy.js";
import { assertOpenaiRequest, isOpenai } from "../providers/openaiLevels.js";
import { withinFast } from "../fastRules.js";
import { withinHighest } from "../highestEffort.js";
import { assertAnthropicThinkingParams } from "../providers/anthropicThinkingDefaults.js";
import { protectedRequestAdmission } from "../../dataflow/providerAdmission.js";
import { decodeResponses } from "../providers/openaiResponsesAdapter.js";
import { recordSearch } from "../web/webEvidence.js";
import { claudeSearch, type WebReply } from "../web/claudeSearch.js";
import { continuationSchema, searchLimit } from "../web/webLimits.js";
import { structuredOutput, type StructuredResult } from "./structuredOutput.js";

/** One model call, as a caller describes it. */
export interface LlmCallSpec {
  /** Requirements checked locally, not serialized into provider params. */
  readonly requiredCapabilities?: readonly string[];
  readonly requiredProtocol?: string;
  readonly providerId: string;
  readonly model: string;
  /** Provider parameters (max_tokens, temperature, …), verbatim into the body. */
  readonly params: Record<string, unknown>;
  /** The `system/prompt` event whose payload is this request's system text. */
  readonly systemPromptEventId: string;
  /** Tools to offer, or null. Committed to the log before the header is written. */
  readonly tools: readonly ToolSchema[] | null;
  readonly signal?: AbortSignal;
  /**
   * The route an earlier attempt of the same step pinned, reused instead of re-pinned (D11): a registry replaced or
   * emptied during a retry backoff does not change the adapter a step sends on. Must name this spec's provider and model.
   */
  readonly pinned?: PinnedRoute;
  /** False when the reply is no part of the answer (an automatic summary): it is never shown as live text. */
  readonly liveText?: false;
}

/** How the runtime is wired. */
export interface LlmRuntimeInit {
  readonly session: SessionService;
  readonly credentials: CredentialsService;
  readonly registry: AdapterRegistry;
  /** Defaults to the platform `fetch`; a stub upstream replaces it in tests. */
  readonly transport?: HttpTransport;
  readonly encoders?: RequestEncoderRegistry;
  readonly now?: () => number;
  readonly onLiveText?: (event: LiveTextPreviewEvent) => void;
  /** The level of thinking and the speed come from the signed record of a chat (src/llm/{highestEffort,fastRules}.ts). */
  readonly levelFromRecord?: boolean;
}

/** Thrown when a call cannot be prepared or dispatched twice. */
export class LlmDispatchError extends Error {
  readonly code: "AMC_LLM_CALL_ALREADY_DISPATCHED";

  constructor(message: string) {
    super(message);
    this.name = "LlmDispatchError";
    this.code = "AMC_LLM_CALL_ALREADY_DISPATCHED";
  }
}

/**
 * A call whose route is pinned and whose bytes are already logged and signed.
 *
 * Single-use by construction. A second dispatch would transmit the same bytes
 * under the same `request/header` commitment twice, so the log would record one
 * request where two were sent — and, worse, both settlements would claim to
 * settle the same header.
 */
export class PreparedCall {
  readonly route: PinnedRoute;

  readonly headerEventId: string;

  readonly requestDigest: string;

  private readonly runtime: LlmRuntime;

  private readonly prepared: PreparedRequest;

  private readonly spec: LlmCallSpec;

  private dispatched = false;

  private settlement: SettledStream | null = null;

  /** @internal — minted only by {@link LlmRuntime.prepare}. */
  constructor(runtime: LlmRuntime, route: PinnedRoute, prepared: PreparedRequest, spec: LlmCallSpec,
    private readonly toolNames: ReadonlyMap<string, string> | null = null) {
    this.runtime = runtime;
    this.route = route;
    this.prepared = prepared;
    this.headerEventId = prepared.headerEventId;
    this.requestDigest = prepared.requestDigest;
    this.spec = spec;
  }

  /**
   * How the dispatch settled, or null while it is still running.
   *
   * Exposed because the settlement is what a caller needs to record a step: the
   * assembly's blocks, its usage, and the id of the row that closed it. A caller
   * that wanted those by re-reading the log would have to find the row first.
   */
  get settled(): SettledStream | null {
    return this.settlement;
  }

  /** Dispatch and stream. Throws {@link LlmError} on any failed settlement. */
  stream(): AsyncIterable<StreamChunk> {
    if (this.dispatched) {
      throw new LlmDispatchError(
        `request ${this.headerEventId} was already dispatched; a prepared call sends exactly once`
      );
    }
    this.dispatched = true;
    return this.runtime.dispatch(this.route, this.prepared, this.spec, (settled) => {
      this.settlement = settled;
    }, this.toolNames);
  }
}

/** HP-22: the floor's refusal of a pinned route, or null; the destination is computed only when a floor is installed. */
function managedRouteRefusal(route: PinnedRoute): string | null {
  const state = loadManagedState();
  if (state.state === "none") return null;
  const url = route.adapter.envelope({ baseUrl: route.baseUrl, model: route.model, body: Buffer.alloc(0), credential: null, extraHeaders: {} }).url;
  return managedModelRefusal(state, route.providerId, route.model, url);
}

export class LlmRuntime {
  private readonly init: LlmRuntimeInit;

  private readonly transport: HttpTransport;

  private readonly now: () => number;

  constructor(init: LlmRuntimeInit) {
    this.init = init;
    this.transport = init.transport ?? fetchTransport;
    this.now = init.now ?? Date.now;
  }

  /** Resolve a route without logging or sending anything. */
  pin(input: { readonly providerId: string; readonly model: string }): PinnedRoute {
    return this.init.registry.pin(input);
  }

  /** Apply an existing router decision explicitly, before a signed request exists. */
  pinVirtual(selection: VirtualRouteSelection): PinnedRoute {
    return this.init.registry.pinVirtual(selection);
  }

  /** Which providers this runtime can reach right now. */
  providers(): readonly string[] {
    return this.init.registry.list();
  }

  /** Local protocol/capability discovery, never a claim of a live model probe. */
  describeProviders(): ReturnType<AdapterRegistry["describe"]> {
    return this.init.registry.describe();
  }

  /**
   * Pin the route and log the request, without sending it.
   *
   * Separated from {@link LlmRuntime.stream} because the agent loop (P3.2) needs
   * the split: it prepares a step's request, then decides — under cancellation,
   * under an approval — whether to dispatch it. The header row exists either
   * way, which is correct: AMC decided to ask the model that, and a request
   * prepared and abandoned is a fact worth having.
   */
  prepare(asked: LlmCallSpec): PreparedCall {
    let spec = asked;
    if (spec.pinned !== undefined && (spec.pinned.providerId !== spec.providerId || spec.pinned.model !== spec.model)) {
      throw new LlmRouteError("AMC_LLM_ROUTE_UNKNOWN", `the step pinned ${spec.pinned.providerId}/${spec.pinned.model}, not ${spec.providerId}/${spec.model}`);
    }
    const pinned = spec.pinned ?? this.init.registry.pin({ providerId: spec.providerId, model: spec.model });
    // HP-22: the organisation floor's model list, on the request's resolved origin, before any signed header row.
    const floor = managedRouteRefusal(pinned);
    if (floor !== null) {
      // Signed before the throw, so the session shows why its turn ended (no request header exists for it).
      this.init.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: MANAGED_MODEL_REFUSED_AUDIT, providerId: pinned.providerId, model: pinned.model, reason: floor } });
      throw new ManagedModelRefused(floor);
    }
    assertRequiredCapabilities(pinned.capabilities, spec.requiredCapabilities);
    if (spec.requiredProtocol !== undefined && pinned.capabilities?.protocol !== spec.requiredProtocol) {
      throw new LlmCapabilityError("required-protocol", pinned.capabilities === null ? "unknown" : "unsupported");
    }
    const route = this.withKeyOfAgent(pinned);
    // PXA-15: retention is the route's policy, committed in the signed header; a caller cannot choose or override it.
    if (Object.hasOwn(spec.params, "cacheRetention")) {
      throw new LlmRouteError("AMC_LLM_ROUTE_INVALID", "cacheRetention is a route setting; it cannot be passed as a request param");
    }
    // The highest level of thinking here, also for a typed flag. Where nobody chose a level, the request may get one.
    const workspace = this.init.session.workspace ?? undefined;
    spec = { ...spec, params: withinHighest(workspace, route.providerId, spec.model, spec.params, this.init.levelFromRecord) };
    // The faster way costs more, and the owner can switch it off. The limit in dollars checks the request on its own.
    spec = { ...spec, params: withinFast(workspace, undefined, route.providerId, spec.model, spec.params, this.init.levelFromRecord) };
    // Review M6: a thinking or effort setting Anthropic documents as a 400 for this model is refused before any row.
    if (route.providerId === "anthropic") assertAnthropicThinkingParams(spec.model, spec.params);
    if (isOpenai(route.providerId)) assertOpenaiRequest(route.providerId, spec.model, spec.params, (spec.tools ?? []).length > 0);
    // Before anything durable: an adapter that cannot carry these params says so
    // now, rather than after a signed header row commits to bytes it will refuse.
    route.adapter.assertParams?.(spec.params);
    // Capture authority before dispatch. Mutating caller-owned schemas after
    // prepare cannot change what this request permits the provider to name.
    const toolNames = usesProviderToolNames(route.encoderId, route.encoderVersion)
      ? bindProviderToolNames(spec.tools ?? []) : null;
    const prepared = prepareRequest(this.init.session, {
      modelMetadata: route.modelMetadata,
      physicalRoute: route.physicalRoute,
      routingDecision: route.routingDecision,
      model: spec.model,
      providerId: route.providerId,
      // The ENCODER comes from the pinned adapter, never from the caller: an
      // adapter transmits one wire shape, and letting a caller name a different
      // one is how a well-formed request of the wrong shape gets sent.
      encoderId: route.encoderId,
      encoderVersion: route.encoderVersion,
      params: route.cacheRetention === undefined ? spec.params : { ...spec.params, cacheRetention: route.cacheRetention },
      systemPromptEventId: spec.systemPromptEventId,
      tools: spec.tools,
      assertRequest: (request) => {
        assertRequestCapabilities(route.capabilities, request);
        // P2-02 admission (`protectedRequestAdmission`, opt-in and latched). The workspace is read per use and never
        // fabricated: a session without one counts as opted in and refuses.
        const admission = protectedRequestAdmission(this.init.session.workspace, route.providerId, route.baseUrl,
          issued => detectProtectedRequest(request, issued));
        if (admission === null) return;
        if (admission.row !== null) {
          try { this.init.session.recordProjectedEvidence(admission.row); } catch { throw new DataFlowRefused("audit_failed"); }
        }
        if (admission.refusal !== null) throw admission.refusal;
        // ponytail: admission runs at prepare only; requestRetry streams right after prepare. Add a dispatch recheck if a
        // caller ever waits between them.
      },
      ...(this.init.encoders !== undefined ? { encoders: this.init.encoders } : {})
    });
    return new PreparedCall(this, route, prepared, spec, toolNames);
  }

  /** An agent with a key of its own never spends the usual one, whichever part of AMC built the route (src/llm/workspaceAis.ts). */
  private withKeyOfAgent(route: PinnedRoute): PinnedRoute {
    const { workspace, agentForEgress } = this.init.session, ref = route.credentialRef;
    let mine: string | null;
    // `checkEgress` stops the request when the signed file does not check out, and records why.
    try { mine = keyForAgent(workspace, agentForEgress.agentId, route); } catch (error) { if (error instanceof AisUnreadable) return route; throw error; }
    return mine === null || mine === ref ? route : { ...route, credentialRef: credentialRef(mine) };
  }

  /** Prepare and dispatch in one call — the direct `ctx.llm.stream()` path. */
  stream(spec: LlmCallSpec): AsyncIterable<StreamChunk> {
    return this.prepare(spec).stream();
  }

  /** One validated object or a typed refusal. An invalid answer permits one additional billed request. */
  structured(spec: LlmCallSpec, schema: Record<string, unknown>): Promise<StructuredResult> {
    return structuredOutput(this, this.init.session, spec, schema);
  }

  /**
   * The dispatch itself.
   *
   * An async generator, so nothing happens until the consumer pulls — which is
   * what makes a `PreparedCall` that is prepared and never streamed cost no
   * network at all.
   *
   * @internal — reached only through {@link PreparedCall.stream}.
   */
  async *dispatch(
    route: PinnedRoute,
    prepared: PreparedRequest,
    spec: LlmCallSpec,
    onSettled: (settled: SettledStream) => void,
    toolNames: ReadonlyMap<string, string> | null = null
  ): AsyncIterable<StreamChunk> {
    // Resolved HERE, per request, and never hoisted: a key rotated between two
    // steps of the same turn applies to the second one.
    let secret: string | null = null, noKey: string | null = null;
    try { if (route.credentialRef !== null) secret = this.init.credentials.resolve(route.credentialRef); }
    catch (error) { if (!(error instanceof KeyProgramError)) throw error; noKey = error.message; } // the person's password program gave none
    let dispatchAttempted = false;
    const recorder = new StreamRecorder({
      session: this.init.session,
      pinned: route,
      headerEventId: prepared.headerEventId,
      requestDigest: prepared.requestDigest,
      credential: this.describeCredential(route),
      secret,
      now: this.now,
      dispatchAttempted: () => dispatchAttempted
    });

    // Explicitly typed so TypeScript treats a call as a never-return and every
    // caller below is understood to terminate. `throw settle(...)` at each call
    // site states the same thing to a reader.
    const settle: (settled: SettledStream) => never = (settled) => {
      onSettled(settled);
      const failure = settled.failure;
      if (failure === null) {
        throw new Error("LlmRuntime.settle was reached with a successful settlement");
      }
      throw new LlmError(failure.message, failure.code, {
        ...(failure.status === undefined ? {} : { status: failure.status }),
        ...(failure.providerRetryAfterMs === undefined
          ? {}
          : { providerRetryAfterMs: failure.providerRetryAfterMs }),
        ...(failure.providerDelayHeader === undefined ? {} : { providerDelayHeader: failure.providerDelayHeader }),
        ...(failure.requestId === undefined ? {} : { requestId: failure.requestId })
      });
    };

    // A route that names a credential which no layer supplies fails BEFORE the
    // network, and still writes a row: "AMC could not call the model because the
    // key was missing" is an operational fact, and one an operator will look for
    // in the log rather than in a terminal that has scrolled.
    if (route.credentialRef !== null && secret === null) {
      throw settle(
        recorder.fail({
          failure: noKey === null ? missingCredentialFailure(route) : { message: `${aiWords({ code: "KEY_PROGRAM" }, false)} ${noKey}`, code: LLM_FAILURE_CODE.MISSING_CREDENTIAL },
          kind: "error",
          httpStatus: null,
          cause: "credential_missing"
        })
      );
    }

    const request = route.adapter.envelope({
      baseUrl: route.baseUrl,
      model: route.model,
      body: prepared.toBytes(),
      credential: secret,
      extraHeaders: route.headers,
      ...(spec.signal !== undefined ? { signal: spec.signal } : {})
    });

    if (spec.signal?.aborted) {
      throw settle(recorder.fail({ failure: { message: "request cancelled before budget admission", code: LLM_FAILURE_CODE.ABORTED }, kind: "aborted", httpStatus: null, cause: "aborted_before_dispatch" }));
    }
    // HP-22 backstop: the floor read again on the exact request, so a floor installed after prepare still applies.
    const floor = managedModelRefusal(loadManagedState(), route.providerId, route.model, request.url);
    if (floor !== null) throw settle(recorder.fail({ failure: { message: floor, code: MANAGED_MODEL_REFUSED }, kind: "error", httpStatus: null, cause: "managed_floor_refused" }));
    try {
      reserveNativeModelBudget(this.init.session, prepared.headerEventId, request);
    } catch (error) {
      // AMC's own admission refused before dispatch; no provider was contacted, so this is never provider QUOTA (P0-59).
      // Evidence that fails verification is not a budget decision either: label it so an operator checks the ledger.
      if (recordsBusy(error)) {
        // A retry, a later step or a new runtime can share a question. Say nothing went out only for the first header.
        let first = false;
        try {
          const headers = this.init.session.readStoredEvents().filter(row => row.event_type === "request/header");
          first = headers.length === 1 && headers[0]!.id === prepared.headerEventId;
        } catch { /* An unreadable record says nothing about earlier sends. */ }
        const code = first ? BUSY_AT_START : RECORDS_BUSY;
        throw settle(recorder.fail({ failure: { code, message: busyWords(code) }, kind: "error", httpStatus: null, cause: "records_busy" }));
      }
      const integrity = error instanceof BudgetEvidenceIntegrityError;
      const code = integrity ? "AMC_EVIDENCE_INTEGRITY" : error instanceof NativeBudgetRefusal ? error.code : "AMC_NATIVE_BUDGET_REFUSED";
      throw settle(recorder.fail({ failure: { message: error instanceof Error ? error.message : "native budget admission failed", code }, kind: "error", httpStatus: null,
        cause: integrity ? "budget_evidence_invalid" : code === "AMC_AGENT_RULES_REFUSED" ? "agent_rules_refused" : "budget_refused" }));
    }

    let response: Awaited<ReturnType<typeof dispatchWithTimeouts>> | undefined;
    try {
      try {
        // The same gate covers injected transports and fetch, before either can transmit the pinned bytes. checkEgress
        // resolves the session's workspace itself and refuses a missing one as workspace_scope_required.
        checkEgress({ workspace: this.init.session.workspace, channel: "provider", url: request.url, providerId: route.providerId, ...this.init.session.agentForEgress }, this.transport);
        assertTrialDispatchAuthority();
        dispatchAttempted = true;
        response = await dispatchWithTimeouts(this.transport, { ...request, redirect: "error",
          ...(spec.signal === undefined ? {} : { signal: spec.signal }) }, route.timeouts);
      } catch (error: unknown) {
        throw settle(recorder.fail(this.transportFailure(error, spec.signal)));
      }

      if (response.status < 200 || response.status >= 300) {
        let bodyText: string;
        try {
          bodyText = await readBodyText(response.body);
          response.assertActive();
        } catch (error) {
          throw settle(recorder.fail({ ...this.decodeFailure(error, spec.signal), httpStatus: response.status }));
        }
        throw settle(
          recorder.fail({
            failure: classifyResponseFailure({ adapter: route.adapter, response, bodyText, now: this.now })
              .failure,
            kind: "error",
            httpStatus: response.status,
            cause: `http_${response.status}`
          })
        );
      }

      // One settlement per dispatch, and the flag is what enforces it across three
      // exits: a clean finish, a throw, and the consumer walking away mid-stream.
      let recorded = false, completing = false;
      const preview = new LiveTextPreview({ sessionId: this.init.session.sessionId, headerEventId: prepared.headerEventId,
        secret, notify: spec.liveText === false ? undefined : this.init.onLiveText, now: this.now,
        // HP-27: the signed commitment each release waits for; an audit row, so it never enters model history.
        record: meta => this.init.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta }) });
      recorder.observeSettlement(settlement => preview.settled(settlement));
      const binding = toolNames === null ? null : new ProviderToolBinding(toolNames);
      const fit = new StreamFit(sessionPayloadCap(this.init.session.workspace));
      try {
        const limit = searchLimit({ ...route, params: spec.params });
        const web: WebReply = { limit, sources: [], failed: false };
        const prior = limit && spec.params.webContinuation ? continuationSchema.parse(spec.params.webContinuation) : undefined;
        const heard = { ...response, reportModel: recorder.hearModel };
        const stream = !limit ? route.adapter.decode(heard) : route.providerId === "anthropic"
          ? route.adapter.decode({ ...heard, body: claudeSearch(response.body, web, prior, secret) }) : decodeResponses(heard, false, web);
        for await (const decoded of stream) {
          // A decoder may salvage already reported usage while unwinding a
          // failed read. Retain that subtotal, but publish no content after abort.
          if (decoded.type !== "usage") response.assertActive();
          const chunk = fit.fit(binding?.bind(decoded) ?? decoded);
          if (chunk === null) continue;
          // Folded and grammar-checked BEFORE the consumer sees it: a chunk that
          // breaks the contract must not reach a caller who might act on it.
          // The preview shows text only after a signed row commits to it (HP-27).
          recorder.push(chunk);
          response.assertActive();
          preview.push(chunk);
          yield chunk;
        }
        response.assertActive();
        if (limit) recordSearch(this.init.session, prepared.headerEventId, route.providerId, web, limit, prior, secret);
        completing = true;
        const settled = recorder.complete(response.status);
        recorded = true;
        // An in-band terminal error — the adapter decoded a provider error event
        // into `finish {kind: "error"}` — is a failure and surfaces as one. The
        // finish chunk has already been yielded, so a consumer that inspects it
        // sees the same facts the throw carries.
        if (settled.failure !== null) throw settle(settled);
        onSettled(web.continuation ? { ...settled, webContinuation: web.continuation } : settled);
      } catch (error: unknown) {
        if (recorded) throw error;
        recorded = true;
        // complete has already attempted the write. A second settlement would hide the lock behind a protocol error.
        if (completing && recordsBusy(error)) throw error;
        const settled = recorder.fail({ ...this.decodeFailure(error, spec.signal), httpStatus: response.status });
        // A protocol violation is OUR bug, not the provider's, and it is rethrown
        // as itself so `instanceof` still tells the two apart. The row is written
        // either way.
        if (isLlmStreamProtocolError(error)) {
          onSettled(settled);
          throw error;
        }
        throw settle(settled);
      } finally {
        try {
          if (!recorded) {
            // The consumer stopped pulling — a `break`, a `return`, an outer throw.
            // Generators are closed by injecting a return, which no `catch` sees, so
            // without this the header would sit forever unsettled and the log would
            // say a request was sent and never answered.
            recorded = true;
            onSettled(
              recorder.fail({
                failure: { message: "stream abandoned by the consumer", code: LLM_FAILURE_CODE.ABORTED },
                kind: "aborted",
                httpStatus: response.status,
                cause: "abandoned"
              })
            );
          }
        } finally {
          // After every settlement, so the end line follows the recorded outcome on each exit.
          preview.finish();
        }
      }
    } finally {
      await response?.close?.();
    }
  }

  /** What the credentials seam says about the reference. Structurally value-free. */
  private describeCredential(route: PinnedRoute): RecordedCredential {
    if (route.credentialRef === null) {
      return { ref: "", configured: false, source: null };
    }
    const described = this.init.credentials.describe(route.credentialRef);
    return {
      ref: credentialRefName(route.credentialRef),
      configured: described.configured,
      source: described.source
    };
  }

  /** A transport that never produced a response — a refused connection, a timeout. */
  private transportFailure(
    error: unknown,
    signal: AbortSignal | undefined
  ): { failure: LlmFailure; kind: "error" | "aborted"; httpStatus: null; cause: string; connectFailed?: string; residency?: RecordedResidency } {
    if (error instanceof TrialDispatchRefused) {
      return {failure:{message:error.message, code:LLM_FAILURE_CODE.TRIAL_AUTHORITY_REFUSED},kind:"aborted",httpStatus:null,cause:"trial_authority_refused"};
    }
    if (error instanceof EgressBlocked) {
      // The decision's fixed codes are recorded beside the failure, so a reader never parses its message for them.
      return { failure: { message: error.message, code: "AMC_RESIDENCY_EGRESS_BLOCKED" }, kind: "error", httpStatus: null, cause: "residency_blocked",
        residency: { reason: error.decision.reason, detail: error.decision.detail ?? error.decision.reason } };
    }
    // An owner stopped AMC or this agent. Nothing was sent, and asking again would meet the same stop.
    if (error instanceof KillSwitchDenied) return { failure: { message: error.message, code: error.code }, kind: "error", httpStatus: null, cause: "kill_switch" };
    if (signal?.aborted === true) {
      return {
        failure: { message: "request aborted before the provider responded", code: LLM_FAILURE_CODE.ABORTED },
        kind: "aborted",
        httpStatus: null,
        cause: "aborted"
      };
    }
    if (refusedRedirect(error)) {
      // A redirect answers the same way every time, so it is in no default retryable set: repeating it would only
      // send the same request body again (signed audio included) to an endpoint that will not take it.
      return { failure: { message: "The provider answered with a redirect. AMC does not follow redirects, so nothing was "
        + "sent to the new address. Check the provider's base URL.", code: "AMC_REDIRECT_REFUSED" },
      kind: "error", httpStatus: null, cause: "redirect_refused" };
    }
    const normalized = normalizeLlmFailure(error);
    // Recorded so budgets can count a connection that never opened as a request that cost nothing.
    const connectFailed = connectFailureCode(error);
    return {
      failure:
        normalized.code === LLM_FAILURE_CODE.UNKNOWN
          ? { ...normalized, code: LLM_FAILURE_CODE.TRANSPORT }
          : normalized,
      kind: "error",
      httpStatus: null,
      cause: "transport",
      ...(connectFailed === undefined ? {} : { connectFailed })
    };
  }

  /** A stream that started and then broke — a bad frame, a dropped socket, a cancel. */
  private decodeFailure(
    error: unknown,
    signal: AbortSignal | undefined
  ): { failure: LlmFailure; kind: "error" | "aborted"; httpStatus: null; cause: string } {
    if (signal?.aborted === true) {
      return {
        failure: { message: "stream aborted by the caller", code: LLM_FAILURE_CODE.ABORTED },
        kind: "aborted",
        httpStatus: null,
        cause: "aborted"
      };
    }
    if (recordsBusy(error)) return { failure: { code: RECORDS_BUSY, message: busyWords(RECORDS_BUSY) }, kind: "error", httpStatus: null, cause: "records_busy" };
    if (isLlmStreamProtocolError(error)) {
      // The AMC_-prefixed code is carried through deliberately: it is in no
      // policy's retryable set, so a signed row can never invite a retry of an
      // adapter bug.
      return {
        failure: { message: error.message, code: error.code },
        kind: "error",
        httpStatus: null,
        cause: "protocol"
      };
    }
    if (isLlmError(error)) {
      return { failure: error.failure, kind: "error", httpStatus: null, cause: "provider" };
    }
    const normalized = normalizeLlmFailure(error);
    return {
      failure:
        normalized.code === LLM_FAILURE_CODE.UNKNOWN
          ? { ...normalized, code: LLM_FAILURE_CODE.TRANSPORT }
          : normalized,
      kind: "error",
      httpStatus: null,
      cause: "decode"
    };
  }
}

/** The failure a route with an unresolvable credential produces. Names, never values. */
function missingCredentialFailure(route: PinnedRoute): LlmFailure {
  const name = route.credentialRef === null ? "(none)" : credentialRefName(route.credentialRef);
  return {
    message: `no layer supplies credential ${name} for provider ${route.providerId}`,
    code: LLM_FAILURE_CODE.MISSING_CREDENTIAL
  };
}

/** fetch with `redirect: "error"` throws TypeError("fetch failed") whose cause says "unexpected redirect" (undici). */
function refusedRedirect(error: unknown): boolean {
  const cause = error instanceof TypeError ? (error as { cause?: unknown }).cause : undefined;
  return cause instanceof Error && cause.message === "unexpected redirect";
}
