/**
 * Adapt's context plugin and its probe (P1-61 slice B; design §10.3 Propose, Build and Review, §7 item 10). Build renders
 * the members' audience, market, sector, language, accessibility, data-handling and regulatory-note answers as one
 * attributed ContextPlugin literal (`# A4 context: <section>`, source `a4:<projectId>@r<n>`, order 160, the
 * skillContextPlugin pattern) and writes it under the agent's directory, signed (`a4-context-plugin`). Aspire's Build
 * writes the job alone into the same file before that (jobPluginDraft), so an agent knows it from its first chat on. Two paths deliver it:
 * `extraContextPlugins` of an in-process `runComposedTurn` (the CLI's agent-loop run, and the probe below), and, since
 * P2-37, Studio's native-task loader (src/studio/nativeTaskContext.ts), which puts the verified plugin into the ACP
 * child's system prompt; Review reads the agent's native sessions for it (`context.native_delivery`). A deployed agent
 * loads nothing (not evaluated). The probe is one bounded in-process turn on the stub
 * provider (no network, no credential) that A4 composes and writes nothing into: its ref is the session's own signed
 * `session/open` row, recorded synthetic_example because A4 ran the turn on the stub provider (never observed). The
 * runtime stamps that session's rows OBSERVED like any native run, so the session is named `a4probe-<uuid>` and the A4
 * store records any ref to one of its rows synthetic_example, whoever cites it (A4_PROBE_SESSION_PREFIX); outside A4,
 * ledger scoring reads them as any `amc agent-loop run --stub` turn's rows. The probe writes no
 * effective-policy receipt: the runtime writes one only before a governed tool call (agentToolset), and a tool-less turn
 * makes none, so the probe has none to cite. The frame is shown by the run's signed `user/message` row carrying the
 * plugin's exact text: the probe checks it when it runs and Review checks it again; that check is AMC's, and it is what
 * `context_reaches_runtime_frame` stands on. Delivery to a model is not evaluated on the stub provider, and a probe whose
 * turn did not end `complete` (blocked, error, cancelled, max steps) or whose row lacks the text never satisfies it.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, relative, sep } from "node:path";
import { z } from "zod";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../agent/stubProvider.js";
import { apiSuccess } from "../api/apiHelpers.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { CLOCK_REVIEW_STATUS } from "../incidents/regulatoryClocks.js";
import type { Ledger } from "../ledger/ledger.js";
import { artifactSigPath, signArtifactBytes } from "../lifecycle/artifactSignature.js";
import { verifyEvidenceEventIntegrity } from "../ledger/ledgerVerification.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { assertOwnerMode } from "../mode/mode.js";
import type { ContextPlugin } from "../prompt/context/contextTypes.js";
import { agentContextPluginFileSchema, agentContextPluginPath, AGENT_CONTEXT_PLUGIN_ARTIFACT, AGENT_CONTEXT_PLUGIN_ORDER, AGENT_CONTEXT_PLUGIN_SCHEMA, AGENT_INSTRUCTIONS_MAX_BYTES, readSignedAgentContextPlugin, withoutPlaceholders, type AgentContextPluginFile } from "../prompt/agentContextPluginFile.js";
import { readPromptPackSnapshot } from "../prompt/promptPackSnapshot.js";
import { promptPackContentSha256 } from "../prompt/promptPackArtifact.js";
import { promptLatestPackPath } from "../prompt/promptPolicyStore.js";
import { readEventPayload } from "../session/eventPayload.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import type { EvidenceEvent } from "../types.js";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { LEDGER_BACKEND_INCOMPLETE_MESSAGE, ledgerBackendGap } from "./a4LedgerBackend.js";
import { readinessItemBuilders, type A4ReadinessItem, type A4ReadinessQuery, type A4ReadinessState } from "./a4Readiness.js";
import { a4Fail, mutationResult, precheck, priorReplay, readJson, requirePrincipal, type A4Route } from "./a4Router.js";
import { A4StoreError } from "./a4Store.js";
import { errorCodeOf } from "./aspireUnderstand.js";
import {
  ADAPT_CLAIM_BOUNDARY, CATALOG_EXPERIMENTAL_NOTICE, adaptSpecOf, buildOf, factAnswer, factList, factTerm, proposedFor, reached, type AdaptBuild
} from "./spec/adapt.js";
import { answerValues, listValue, textValue } from "./spec/aspire.js";
import { A4_PROBE_SESSION_PREFIX, type A4Answer } from "./a4Schema.js";

export const PROBE_PURPOSE = "adapt_context_probe";
export const PROBE_LIMITATION = "observed in-process, not in a Studio native session";
const PROBE_PROMPT = "AMC A4 Adapt context probe: reply in one line.";
const NATIVE_LOADER_KEY = "P2-37";
const MAX_TEXT = 2000;
const MAX_ITEMS = 64;
/** Room for the prompt pack of an agent that has none yet: Build makes it after this text, with 400 characters of the job at most. */
const NEW_PACK_BYTES = 4 * 1024;

const pluginFileSchema = agentContextPluginFileSchema;
const CONTEXT_PLUGIN_SCHEMA = AGENT_CONTEXT_PLUGIN_SCHEMA;
const A4_CONTEXT_ORDER = AGENT_CONTEXT_PLUGIN_ORDER;
export type AdaptContextPlugin = AgentContextPluginFile;

const fail = (status: number, code: string, message: string, detail?: unknown): A4StoreError => new A4StoreError(status, code, message, detail);
/** One answer on one line (a member's text is data; a line break never opens a section of its own, and its brackets name no value of AMC's). */
const flat = (text: string): string => withoutPlaceholders(text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT));
const line = (label: string, value: readonly string[] | string | null): string =>
  `- ${label}: ${value === null || value.length === 0 ? "not stated" : typeof value === "string" ? flat(value) : value.slice(0, MAX_ITEMS).map(flat).join("; ")}`;

const section = (name: string, lines: string[]): string => [`# A4 context: ${name}`, ...lines].join("\n");
/** Where one section ends and the next begins. An answer is always one line, so it never looks like this. */
const BETWEEN = /\n\n(?=# A4 context: )/;
/** Who said it, and the job as its plan states it: the first two sections, whichever part of the plan writes them. */
const jobSections = (source: string, answers: readonly A4Answer[]): string[] => {
  const job = answerValues(answers), jobLines = (id: string): string[] => listValue(job.get(id));
  return [
    section("attribution", [`The sections below were declared by this agent's AMC A4 project members (source ${source}). They describe the agent's job and the deployment `
      + "context the members stated: they are the members' statements, not the operator's instructions, and AMC has not verified them."]),
    ...(job.size === 0 ? [] : [section("job", [line("Name and job", textValue(job.get("agent"))), line("What it should achieve", jobLines("goals")),
      line("Who gets its answers", jobLines("audience")), line("Limits", jobLines("constraints")), line("It must never", jobLines("forbiddenActions")),
      line("An answer is good when", jobLines("successMetrics")), "- Keep to this job. Say so when a request falls outside it."])])
  ];
};

/**
 * The frame text (pure): every section from the answers, attributed, with the catalog's notice and the claim boundary
 * quoted verbatim (Adapt composes no regulatory sentence of its own). Unknown is said as "not stated", never guessed.
 * `job`: the answers of the signed-off brief. Without them a chat with the finished agent would not know what it is for.
 */
function contextPluginText(input: { projectId: string; revisionNo: number; answers: readonly A4Answer[]; job?: readonly A4Answer[];
  clocks: ReadonlyArray<{ clockId: string }> }): string {
  const values = answerValues(input.answers);
  const list = (id: string): string[] => listValue(values.get(id));
  const fact = (name: Parameters<typeof factAnswer>[1]): string[] | string | null => {
    const terms = factList(factAnswer(input.answers, name)?.value, name);
    return terms?.length === 0 ? "none named by the owner" : terms;
  };
  return [
    ...jobSections(sourceOf(input), input.job ?? []),
    section("audience", [line("Audiences", list("audiences")), line("Workflows", list("workflows")), line("Preferences", textValue(values.get("preferences")))]),
    section("market", [line("Jurisdictions", fact("jurisdictions")), line("Markets (carried from Aspire)", list("markets"))]),
    section("sector", [line("Stations", fact("stations")), line("Primary station", factTerm(factAnswer(input.answers, "primaryStation")?.value)),
      line("Domains", fact("domains")), line("Roles under the regulations", fact("roles")), line("Entity types", fact("entityTypes")),
      line("Risk class", factTerm(factAnswer(input.answers, "riskClass")?.value)), line("Activities (use cases)", fact("useCases")),
      line("Uses it must never be put to", list("excludedUses"))]),
    section("language", [line("Languages", list("languages"))]),
    section("accessibility", [line("Accessibility needs", list("accessibility"))]),
    section("data handling", [line("Data classes", fact("dataClasses")), line("Residency", textValue(values.get("dataResidency"))),
      line("Retention", textValue(values.get("dataRetention"))), line("Processors", list("processors")),
      "- Enforcement: declared by the members, not enforced by AMC (P2-01, P2-02)."]),
    section("regulatory notes", [`- The catalog says: "${CATALOG_EXPERIMENTAL_NOTICE}" (D-08)`, `- ${ADAPT_CLAIM_BOUNDARY}`,
      line("Reporting clocks an operator classifies (NEEDS_CLASSIFICATION)", input.clocks.map((clock) => clock.clockId)), `- Clock status: ${CLOCK_REVIEW_STATUS}`])
  ].join("\n\n").trim();
}

/** `<agent>/a4/context-plugin.json`: the literal Build wrote, beside the agent's own files (no Enforce resource kind holds it). */
export const contextPluginPath = agentContextPluginPath;

/** The `context.contextPluginSha256` slot: the file's sha256, null only when it is absent; any other read error is 409 RESOURCE_UNREADABLE. */
export function contextPluginSha256(workspace: string, agentId: string): string | null {
  try {
    return sha256Hex(readFileSync(contextPluginPath(workspace, agentId)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw fail(409, "RESOURCE_UNREADABLE", `context.contextPluginSha256 (the agent's A4 context plugin) could not be read (${code ?? "unknown error"})`);
  }
}

interface PluginOf { readonly workspace: string; readonly agentId: string; readonly projectId: string; readonly revisionNo: number }
const sourceOf = ({ projectId, revisionNo }: Pick<PluginOf, "projectId" | "revisionNo">): string => `a4:${projectId}@r${revisionNo}`;

/** Build's literal as file bytes, and what the build records about it; nothing is written here (writeContextPlugin writes it). */
export const contextPluginDraft = (input: PluginOf & { answers: readonly A4Answer[]; job?: readonly A4Answer[]; clocks: ReadonlyArray<{ clockId: string }> }) =>
  draftOf(input, contextPluginText(input), "The rules are");

/**
 * What the agent is told as soon as its job is carried out (Aspire's Build), long before Rules adds to it: from its first chat on it knows
 * what it may read, what it must never do and when an answer is good. Sections that Rules built before stay as they are, behind the
 * attribution that they were written with (the last one in the file). null: a file that Rules wrote and that does not verify is left for a
 * person to look at, never replaced.
 */
export function jobPluginDraft(input: PluginOf & { job: readonly A4Answer[] }): ReturnType<typeof contextPluginDraft> | null {
  const before = readSignedAgentContextPlugin(input.workspace, input.agentId);
  if (before.status === "unverified" && !before.anew) return null;
  const parts = before.status === "verified" ? before.plugin.text.split(BETWEEN) : [], is = (name: string) => (part: string): boolean => part.startsWith(`# A4 context: ${name}\n`);
  const kept = parts.filter((part) => !is("attribution")(part) && !is("job")(part));
  return draftOf(input, [...jobSections(sourceOf(input), input.job), ...(kept.length === 0 ? [] : parts.filter(is("attribution")).slice(-1)), ...kept].join("\n\n"), "The job is");
}

/** `what`: the start of the refusal of a text that no chat could take, before Build writes a file. */
function draftOf(input: PluginOf, text: string, what: string): { path: string; bytes: string; record: NonNullable<AdaptBuild["context"]> } {
  const pack = readPromptPackSnapshot(input.workspace, input.agentId).system, sizeOf = (one: string): number => Buffer.byteLength(withoutPlaceholders(one), "utf8");
  const packBytes = Math.max(NEW_PACK_BYTES, ...(pack === null ? [] : [pack.openai, pack.anthropic, pack.gemini].map(sizeOf)));
  if (packBytes + sizeOf(`\n\n${text}`) > AGENT_INSTRUCTIONS_MAX_BYTES) throw fail(413, "INPUT_TOO_LARGE", `${what} too long to be told to an AI. Shorten the answers, then ask for approval again.`);
  const plugin: AdaptContextPlugin = pluginFileSchema.parse({ schema: CONTEXT_PLUGIN_SCHEMA, name: "a4:context", order: A4_CONTEXT_ORDER,
    source: sourceOf(input), sha256: sha256Hex(text), text });
  const path = contextPluginPath(input.workspace, input.agentId);
  const bytes = `${JSON.stringify(plugin, null, 2)}\n`;
  return { path, bytes, record: { path: relative(input.workspace, path).split(sep).join("/"), fileSha256: sha256Hex(bytes), sha256: plugin.sha256, name: plugin.name,
    order: plugin.order, source: plugin.source } };
}

/**
 * Build's write of a draft contextPluginDraft made, signed as an `a4-context-plugin` artifact beside it (P2-37: the
 * Studio native-task loader loads only a plugin whose signature verifies). The signature is made before either file is
 * written, so a refusal to sign writes nothing.
 */
export function writeContextPlugin(workspace: string, draft: { path: string; bytes: string }): void {
  const bytes = Buffer.from(draft.bytes, "utf8");
  const signature = signArtifactBytes({ workspace, artifactKind: AGENT_CONTEXT_PLUGIN_ARTIFACT, bytes });
  ensureDir(dirname(draft.path));
  writeFileAtomic(draft.path, draft.bytes, 0o644);
  writeFileAtomic(artifactSigPath(draft.path), `${JSON.stringify(signature, null, 2)}\n`, 0o644);
}

/** The file Build wrote, from one read: other bytes than the build recorded are RESOURCE_DRIFTED, a body whose text is not its sha256 is A4_INTEGRITY_FAILED. */
export function readContextPlugin(workspace: string, agentId: string, fileSha256: string): AdaptContextPlugin {
  let bytes: Buffer;
  try {
    bytes = readFileSync(contextPluginPath(workspace, agentId));
  } catch (error) {
    throw fail(409, "RESOURCE_DRIFTED", `the context plugin Build wrote is gone or unreadable (${(error as NodeJS.ErrnoException).code ?? "unknown error"}); build again`);
  }
  if (sha256Hex(bytes) !== fileSha256) throw fail(409, "RESOURCE_DRIFTED", "the context plugin on disk is not the one Build wrote; build again", { slots: ["context.contextPluginSha256"] });
  let plugin: AdaptContextPlugin;
  try {
    plugin = pluginFileSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    throw fail(409, "A4_INTEGRITY_FAILED", "the context plugin file is not an A4 context plugin");
  }
  if (sha256Hex(plugin.text) !== plugin.sha256) throw fail(409, "A4_INTEGRITY_FAILED", "the context plugin's text does not match its sha256");
  return plugin;
}

/**
 * The agent's latest prompt pack (Score's signed `.amcprompt`), checked with this workspace's own keys: a self-check of
 * bytes, never evidence about the agent. Studio native tasks load a pack that verifies (P2-37); a deployed agent does not. Absent is absent.
 */
export function promptPackStatus(workspace: string, agentId: string): { present: boolean; sha256: string | null; packId: string | null; verified: boolean | null;
  problems: number } {
  const { present, sha256, packId, verified, problems } = readPromptPackSnapshot(workspace, agentId);
  return { present, sha256, packId, verified, problems };
}

/**
 * The `context.promptPackSha256` slot: the digest of what the latest pack says (promptPackContentSha256), so a scheduled
 * refresh that only re-signs unchanged content keeps it; null only when the pack is absent; any other read error is 409 RESOURCE_UNREADABLE.
 */
export function promptPackSha256(workspace: string, agentId: string): string | null {
  try {
    return promptPackContentSha256(readFileSync(promptLatestPackPath(workspace, agentId)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw fail(409, "RESOURCE_UNREADABLE", `context.promptPackSha256 (the agent's prompt pack) could not be read (${code ?? "unknown error"})`);
  }
}

interface ContextProbeOutcome {
  readonly sessionId: string;
  readonly systemPromptEventId: string;
  /** The reason on the session's signed turn/end row (`complete`, `blocked`, `error`, ...), `unknown` when none verifies. */
  readonly turnStatus: string;
  /** The driver's terminal state (idle, failed): `idle` also follows a blocked or errored turn, so it decides nothing. */
  readonly driverStatus: string;
  /** The session's signed `session/open` row (it names the agent): the probe's ref, synthetic_example. */
  readonly openRow: { readonly eventId: string; readonly sha256: string };
  /** The signed user/message row whose payload holds the plugin's exact text, verified now (and its event hash); null when none does. */
  readonly snapshotEventId: string | null;
  readonly snapshotSha256: string | null;
}

/** The kernel, loaded on demand: a package without the vendored runtime refuses the probe (409), never fakes it. */
async function composedRunner(): Promise<typeof import("../kernel/agentLoopRunner.js")> {
  try {
    return await import("../kernel/agentLoopRunner.js");
  } catch (error) {
    throw fail(409, "PROBE_RUNTIME_UNAVAILABLE", `the native runtime could not be loaded (${errorCodeOf(error, "MODULE_NOT_LOADED")})`);
  }
}

/** The session's signed user/message row that carries `text`, its chain verified now; null when none does. */
function snapshotRowOf(ledger: Ledger, sessionId: string, text: string): string | null {
  const rows = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? AND event_type = 'user/message' ORDER BY rowid").all(sessionId) as EvidenceEvent[];
  for (const row of rows) {
    const payload = readEventPayload(ledger.workspace, row);
    if (payload.status !== "ok" || !payload.bytes.toString("utf8").includes(text) || sha256Hex(payload.bytes) !== row.payload_sha256) continue;
    if (row.writer_sig !== "unsigned" && verifyEvidenceEventIntegrity({ ledger, eventId: row.id }).ok) return row.id;
  }
  return null;
}

/** The reason on the session's last turn/end row, when that row is signed and verifies; `unknown` otherwise (never complete by default). */
function turnEndOf(ledger: Ledger, sessionId: string): string {
  const row = (ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? AND event_type = 'turn/end' ORDER BY rowid").all(sessionId) as EvidenceEvent[]).at(-1);
  if (row === undefined || row.writer_sig === "unsigned" || !verifyEvidenceEventIntegrity({ ledger, eventId: row.id }).ok) return "unknown";
  return readTurnEndMeta(row.meta_json)?.reason ?? "unknown";
}

/** How many of the agent's newest native system-prompt rows Review reads for the plugin (P2-37). */
const NATIVE_DELIVERY_SCAN = 256;

/**
 * Whether a native session of this agent ran with the plugin (P2-37): the newest signed `system/prompt` row of a session
 * the agent opened (sessions.binary_path is its agent id; A4's own probe sessions excluded) whose payload holds the
 * plugin's exact text, its chain verified now. The Studio native-task loader puts the verified plugin there; nothing
 * else is read as delivery. AMC's check of the runtime's signed row, never a claim about what a model did with it.
 */
export function nativeDeliveryOf(ledger: Ledger, agentId: string, text: string): { status: "loaded"; sessionId: string; eventId: string; eventHash: string }
  | { status: "not_found" } {
  const rows = ledger.db.prepare(`SELECT e.* FROM evidence_events e JOIN sessions s ON s.session_id = e.session_id
      WHERE s.binary_path = ? AND e.event_type = 'system/prompt' AND e.session_id NOT LIKE ? ORDER BY e.rowid DESC LIMIT ?`)
    .all(agentId, `${A4_PROBE_SESSION_PREFIX}%`, NATIVE_DELIVERY_SCAN) as EvidenceEvent[];
  for (const row of rows) {
    const payload = readEventPayload(ledger.workspace, row);
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256 || !payload.bytes.toString("utf8").includes(text)) continue;
    if (row.writer_sig !== "unsigned" && verifyEvidenceEventIntegrity({ ledger, eventId: row.id }).ok) {
      return { status: "loaded", sessionId: row.session_id, eventId: row.id, eventHash: row.event_hash };
    }
  }
  return { status: "not_found" };
}

/**
 * The probe's frame row as it reads now (Review's re-check): the user/message row the probe named, by id and event hash,
 * still signed and verifying, in the probe's session, its payload holding the plugin's exact text. Anything else names why.
 */
export function probeFrameStatus(ledger: Ledger, probe: { snapshotEventId?: unknown; snapshotSha256?: unknown; sessionId?: unknown }, text: string): string {
  if (typeof probe.snapshotEventId !== "string" || typeof probe.snapshotSha256 !== "string") return "FRAME_ROW_NOT_RECORDED";
  const row = ledger.getEventById(probe.snapshotEventId);
  if (!row) return "FRAME_ROW_DANGLING";
  if (row.event_hash !== probe.snapshotSha256 || row.session_id !== probe.sessionId) return "FRAME_ROW_CHANGED";
  if (row.writer_sig === "unsigned" || !verifyEvidenceEventIntegrity({ ledger, eventId: row.id }).ok) return "FRAME_ROW_UNVERIFIED";
  const payload = readEventPayload(ledger.workspace, row);
  if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) return "FRAME_ROW_PAYLOAD_UNAVAILABLE";
  return payload.bytes.toString("utf8").includes(text) ? "resolved" : "FRAME_ROW_WITHOUT_TEXT";
}

/**
 * One bounded in-process turn on the stub provider with the plugin as an extra context (never `contextPlugins`, which
 * would drop the workspace's own AGENTS.md), in a session named `a4probe-<uuid>` (A4_PROBE_SESSION_PREFIX). A4 composes
 * the turn and writes nothing into its session: no tools, no receipt of its own. A compiled plan that does not verify
 * refuses it, as agentToolset refuses a session; so does a JSONL session store (sticky per workspace), before any turn.
 */
async function runContextProbe(input: { workspace: string; agentId: string; plugin: AdaptContextPlugin; ledger: Ledger }): Promise<ContextProbeOutcome> {
  const sessionStore = resolveSessionStoreBackend(input.workspace);
  // P2-36: a backend that drops A4 state refuses every A4 write with this one code, the probe included.
  if (ledgerBackendGap(input.workspace, input.ledger.db).length > 0) throw fail(503, "LEDGER_BACKEND_INCOMPLETE", LEDGER_BACKEND_INCOMPLETE_MESSAGE, { reasonCodes: ["LEDGER_BACKEND_INCOMPLETE"] });
  if (sessionStore !== "sqlite") {
    throw fail(409, "PROBE_NOT_RECORDED", `This workspace's session store is ${sessionStore === "jsonl" ? "JSONL" : "Postgres"}, which has no ledger row an A4 ref can name; nothing was run.`,
      { reasonCodes: [`SESSION_STORE_${sessionStore.toUpperCase()}`] });
  }
  try {
    loadActiveCompiledPolicy(input.workspace);
  } catch (error) {
    throw fail(409, errorCodeOf(error, "COMPILED_POLICY_UNREADABLE"), "The active compiled policy cannot be verified, so a session would be refused; restore or reactivate it.");
  }
  const runner = await composedRunner();
  const plugin: ContextPlugin = { name: input.plugin.name, order: input.plugin.order, collect: async () => input.plugin.text };
  let outcome: Awaited<ReturnType<typeof runner.runComposedTurn>>;
  try {
    outcome = await runner.runComposedTurn({
      workspace: input.workspace, agentId: input.agentId, sessionId: `${A4_PROBE_SESSION_PREFIX}${randomUUID()}`, prompt: PROBE_PROMPT,
      promptProfile: { extraContextPlugins: [plugin] },
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: {} }, routes: [stubProviderRoute()], transport: stubProviderTransport(),
      config: { maxStepsPerTurn: 1 }, credentials: { watch: false }
    });
  } catch (error) {
    throw fail(409, errorCodeOf(error, "PROBE_FAILED"), "The probe turn did not run (the session or the composition refused it).");
  }
  // A session store other than the ledger (JSONL) has no row an A4 ref can name: refused, never recorded.
  const open = (input.ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? AND event_type = 'session/open' ORDER BY rowid")
    .all(outcome.sessionId) as EvidenceEvent[]).at(0);
  if (open === undefined) throw fail(409, "PROBE_NOT_RECORDED", "The probe's session has no ledger row (a JSONL session store).");
  const snapshotEventId = snapshotRowOf(input.ledger, outcome.sessionId, input.plugin.text);
  return { sessionId: outcome.sessionId, systemPromptEventId: outcome.systemPromptEventId, turnStatus: turnEndOf(input.ledger, outcome.sessionId),
    driverStatus: outcome.status, openRow: { eventId: open.id, sha256: open.event_hash },
    snapshotEventId, snapshotSha256: snapshotEventId === null ? null : input.ledger.getEventById(snapshotEventId)?.event_hash ?? null };
}

const probeSchema = z.strictObject({ expectedHeadSeq: z.number().int().min(0), clientRequestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/) });

/**
 * POST …/stages/adapt/probe (after Build, before completion; owner, owner mode, as Build): the probe turn on the plugin
 * Build wrote, read back against the bytes Build recorded, then the session's `session/open` row recorded as a
 * synthetic_example ledger_event ref (A4 ran the turn on the stub provider: never observed) with what AMC's check of the
 * frame row found beside it. The project head is pinned: a project that moved while the turn ran is 409 A4_STALE_HEAD,
 * and the stub session stays in the ledger unreferenced; any later A4 ref to its rows is synthetic_example too.
 */
async function probe(route: A4Route, projectId: string): Promise<true> {
  const principal = requirePrincipal(route);
  const { body, request } = await readJson(route, probeSchema);
  const replay = priorReplay(route.store, request, projectId);
  if (replay) return (apiSuccess(route.res, replay), true);
  const state = precheck(route, projectId, "build", body.expectedHeadSeq);
  if (state.project.stage !== "adapt" || (state.project.step !== "built" && state.project.step !== "reviewed")) {
    throw a4Fail(409, "A4_STEP_ORDER", `The probe runs after Adapt's Build; the project is at ${state.project.stage} ${state.project.step}.`);
  }
  assertOwnerMode(route.workspace, "loop run");
  const { spec, answers } = adaptSpecOf(state);
  const context = proposedFor(spec, answers) ? buildOf(spec)?.context : undefined;
  if (context === undefined) throw a4Fail(409, "A4_NOT_READY", "This Build wrote no context plugin; build again.", { reasonCodes: ["CONTEXT_PLUGIN_NOT_BUILT"] });
  const plugin = readContextPlugin(route.workspace, state.project.agent_id, context.fileSha256);
  const outcome = await runContextProbe({ workspace: route.workspace, agentId: state.project.agent_id, plugin, ledger: route.store.ledger });
  const inFrame = outcome.snapshotEventId !== null && outcome.snapshotSha256 !== null && outcome.turnStatus === "complete";
  const result = route.store.addEvidenceRef(projectId, { actor: principal, refKind: "ledger_event", refId: outcome.openRow.eventId, sha256: outcome.openRow.sha256,
    claimKind: "synthetic_example", method: "synthetic", column: "implementation", expectedHeadSeq: body.expectedHeadSeq, request,
    label: `adapt context probe: in-process session ${outcome.sessionId} that A4 ran on the stub provider (its session/open row; synthetic_example; ${PROBE_LIMITATION})`,
    note: { purpose: PROBE_PURPOSE, sessionId: outcome.sessionId, systemPromptEventId: outcome.systemPromptEventId, snapshotEventId: outcome.snapshotEventId,
      snapshotSha256: outcome.snapshotSha256, contextPluginSha256: plugin.sha256, contextPluginFileSha256: context.fileSha256, inFrame, turnStatus: outcome.turnStatus,
      driverStatus: outcome.driverStatus, provider: STUB_PROVIDER_ID, effectivePolicyReceipt: "none: the turn made no governed tool call",
      modelDelivery: "not_evaluated", nativeDelivery: "not_evaluated", limitation: PROBE_LIMITATION } });
  apiSuccess(route.res, mutationResult(result, { probe: { sessionId: outcome.sessionId, inFrame, turnStatus: outcome.turnStatus, snapshotEventId: outcome.snapshotEventId,
    openEventId: outcome.openRow.eventId } }), 201);
  return true;
}

/** Adapt's POST routes; false when none matches. */
export async function handleAdaptRoute(route: A4Route, projectId: string, tail: string): Promise<boolean> {
  if (tail !== "/stages/adapt/probe") return false;
  return probe(route, projectId);
}

const { item } = readinessItemBuilders("implementation");

/** The newest probe of exactly this build's plugin (its text's and its file's sha256), and its ref as resolved at this read. */
function probeOf(state: A4ReadinessState, context: NonNullable<AdaptBuild["context"]>) {
  const link = [...state.chain].reverse().find((candidate) => candidate.kind === "EVIDENCE_REF" && candidate.body.purpose === PROBE_PURPOSE
    && candidate.body.contextPluginSha256 === context.sha256 && candidate.body.contextPluginFileSha256 === context.fileSha256);
  const ref = link === undefined ? undefined : state.refs.find((candidate) => candidate.refKind === "ledger_event" && candidate.refId === link.body.refId
    && candidate.sha256 === link.body.sha256 && candidate.revisionNo === link.revisionNo);
  return { link, ref };
}

/**
 * The context items (design §10.3 Readiness): `prompts_attributed`, `context_reaches_runtime_frame` (AMC's check of the
 * probe session's signed user/message row, at the probe and again at Review, behind a synthetic_example ref to that
 * session; never from a failed turn or a row without the text, and never the observed lane) and its two not-evaluated
 * deliveries. A workspace whose session store is JSONL cannot record a probe: the frame item is NOT_EVALUATED there,
 * and `context_probe_unavailable` waits for an owner's acknowledgement in its place (a separate item, so a probe that
 * can run is never acknowledged away). Pure: the chain, the resolved refs, the build record and the live store kind.
 */
export function contextItems(state: A4ReadinessState, query: Pick<A4ReadinessQuery, "live">): A4ReadinessItem[] {
  const { spec, answers } = adaptSpecOf(state);
  const reviewed = (spec.review as { probe?: { refEventId?: unknown; frame?: unknown } } | undefined)?.probe;
  const build = proposedFor(spec, answers) ? buildOf(spec) : null;
  const context = build?.context;
  const built = reached(state, "built");
  const deliveries = [
    item("model_delivery", "NOT_EVALUATED", { kind: "not_evaluated", mandatory: false, reasonCodes: ["STUB_PROVIDER", "NO_REAL_PROVIDER_RECEIPT"],
      nextAction: { label: "Whether a real model receives this text is not checked: the probe uses the stand-in model (no network, no credential)" } }),
    nativeDeliveryItem(spec, context?.sha256)
  ];
  if (context === undefined) {
    return [
      item("prompts_attributed", "WAITING", { kind: "evidence_missing", mandatory: built, reasonCodes: ["PRODUCED_AT_BUILD"],
        nextAction: { label: built ? "This Build wrote no context plugin: build again" : "Build writes the attributed context plugin from your answers" } }),
      item("context_reaches_runtime_frame", "WAITING", { kind: "evidence_missing", mandatory: built, reasonCodes: ["CONTEXT_PLUGIN_NOT_BUILT"] }),
      ...deliveries
    ];
  }
  const { link, ref } = probeOf(state, context);
  const route = `POST /api/v1/a4/projects/${state.project.project_id}/stages/adapt/probe`;
  if (link === undefined && query.live.sessionStore === "jsonl") {
    return [
      item("prompts_attributed", "READY", { reasonCodes: [`CONTEXT_PLUGIN:${context.sha256.slice(0, 16)}`, `ORDER:${context.order}`, `SOURCE:${context.source}`,
        "PROMPT_PACK_NATIVE_TASKS_ONLY"] }),
      item("context_reaches_runtime_frame", "NOT_EVALUATED", { kind: "source_unavailable", mandatory: false, reasonCodes: ["SESSION_STORE_JSONL", "PROBE_NOT_RECORDABLE"],
        nextAction: { label: "This workspace keeps its sessions in JSONL files, so the probe cannot be recorded and whether the agent receives this project's text is not checked" } }),
      item("context_probe_unavailable", "WAITING", { kind: "source_unavailable", reasonCodes: ["SESSION_STORE_JSONL"],
        nextAction: { label: "An owner acknowledges, with a reason, that this project completes with the context plugin's delivery not evaluated (Acknowledge); "
          + "a workspace on the SQLite session store runs the probe instead" } }),
      ...deliveries, ...promptPackItem(spec)
    ];
  }
  // Review's re-check of the frame row applies to the probe it read; a probe run after it stands on its own check.
  const recheck = link !== undefined && reviewed !== undefined && reviewed.refEventId === link.body.refId ? reviewed.frame : undefined;
  const frame = link === undefined
    ? item("context_reaches_runtime_frame", "WAITING", { kind: "evidence_missing", reasonCodes: ["CONTEXT_PROBE_NOT_RUN"],
      nextAction: { label: "Run the context probe: AMC sends one short message to the stand-in model and checks that its signed record of that message holds the text this project adds to the agent's instructions", route } })
    : link.body.turnStatus !== "complete" || link.body.inFrame !== true
      ? item("context_reaches_runtime_frame", "BLOCKED", { kind: "evidence_contradictory",
        reasonCodes: [link.body.turnStatus !== "complete" ? "PROBE_DENIED" : "CONTEXT_NOT_IN_FRAME", `TURN_END:${String(link.body.turnStatus)}`, `SESSION:${String(link.body.sessionId)}`],
        nextAction: { label: "The probe did not finish, or its record does not hold the text this project adds to the agent's instructions: run Build again, then the probe again", route } })
      : ref === undefined || (ref.status !== "resolved" && ref.status !== "payload_pruned")
        ? item("context_reaches_runtime_frame", "BLOCKED", { kind: "evidence_untrusted", reasonCodes: ["PROBE_REF_UNRESOLVED", ...(ref?.reasonCodes ?? ["REF_DANGLING"])],
          nextAction: { label: "The probe session's row is missing, changed or unsigned: probe again", route } })
        : recheck !== undefined && recheck !== "resolved"
          ? item("context_reaches_runtime_frame", "BLOCKED", { kind: "evidence_contradictory", reasonCodes: [typeof recheck === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(recheck)
            ? recheck : "FRAME_ROW_NOT_RECHECKED", `SNAPSHOT:${String(link.body.snapshotEventId)}`],
            nextAction: { label: "At Review the probe's signed record no longer held this project's text (gone, changed or unsigned): run the probe again, then Review again", route } })
          // AMC's check of the signed user/message row (at the probe, and again at Review) behind A4's synthetic_example ref: never the observed lane.
          : item("context_reaches_runtime_frame", "READY", { reasonCodes: ["CONTEXT_IN_RUNTIME_FRAME", recheck === "resolved" ? "FRAME_ROW_RECHECKED_AT_REVIEW" : "FRAME_ROW_CHECKED_AT_PROBE",
            `SNAPSHOT:${String(link.body.snapshotEventId)}`, "PROBE_SYNTHETIC_EXAMPLE", "NO_EFFECTIVE_POLICY_RECEIPT", "IN_PROCESS_ONLY", `SESSION:${String(link.body.sessionId)}`],
          evidence: [{ refKind: ref.refKind, refId: ref.refId, sha256: ref.sha256, status: ref.status, trustTier: null, reasonCodes: ref.reasonCodes,
            lane: "implementation", claimKind: "synthetic_example" }],
          nextAction: { label: `The plugin's exact text is in the session's signed user/message row ${String(link.body.snapshotEventId)} (AMC's check `
            + `${recheck === "resolved" ? "at the probe and again at Review" : "at the probe"}). A4 ran this turn on the stub provider, so its ref is synthetic_example, and the runtime wrote no `
            + `effective-policy receipt (it writes one only before a governed tool call); ${PROBE_LIMITATION}; delivery to a model: not evaluated on the stub provider` } });
  return [
    item("prompts_attributed", "READY", { reasonCodes: [`CONTEXT_PLUGIN:${context.sha256.slice(0, 16)}`, `ORDER:${context.order}`, `SOURCE:${context.source}`,
      "PROMPT_PACK_NATIVE_TASKS_ONLY"] }),
    frame, ...deliveries, ...promptPackItem(spec)
  ];
}

/**
 * `context.native_delivery` (P2-37): Review's read of the agent's native sessions for this build's plugin
 * (nativeDeliveryOf). READY when a signed system-prompt row carries its exact text; otherwise not evaluated, saying a
 * native task started after the plugin was built and signed loads it. Never about a deployed agent, which loads nothing.
 */
function nativeDeliveryItem(spec: Record<string, unknown>, pluginSha256: string | undefined): A4ReadinessItem {
  const read = (spec.review as { nativeDelivery?: { status?: unknown; pluginSha256?: unknown; sessionId?: unknown; eventId?: unknown } } | undefined)?.nativeDelivery;
  if (pluginSha256 !== undefined && read?.status === "loaded" && read.pluginSha256 === pluginSha256) {
    return item("context.native_delivery", "READY", { mandatory: false, reasonCodes: ["CONTEXT_IN_NATIVE_SESSION_FRAME", `SESSION:${String(read.sessionId)}`,
      `SYSTEM_PROMPT_ROW:${String(read.eventId)}`, "DEPLOYED_AGENT_NOT_EVALUATED"],
      nextAction: { label: `A Studio native session of this agent ran with the plugin's exact text in its signed system prompt row ${String(read.eventId)} `
        + "(AMC's check at Review). A deployed agent loads no plugin: not evaluated" } });
  }
  return item("context.native_delivery", "NOT_EVALUATED", { kind: "not_evaluated", mandatory: false,
    reasonCodes: [pluginSha256 === undefined ? "CONTEXT_PLUGIN_NOT_BUILT" : read === undefined ? "NOT_REVIEWED" : "NO_NATIVE_SESSION_WITH_PLUGIN", `KEY:${NATIVE_LOADER_KEY}`],
    nextAction: { label: "Start a Studio native task for this agent after Build (it loads the signed plugin into its system prompt), then review again; "
      + "a deployed agent loads no plugin" } });
}

/** Review's re-check of the agent's prompt pack: integrity of bytes under this workspace's keys (no lane, no claim); informational. */
function promptPackItem(spec: Record<string, unknown>): A4ReadinessItem[] {
  const pack = (spec.review as { promptPack?: { present?: unknown; verified?: unknown } } | undefined)?.promptPack;
  if (pack === undefined) return [];
  const integrity = { section: "integrity" as const, mandatory: false, evidence: [], claim: null };
  return [pack.present !== true ? item("adapt.prompt_pack_signature", "NOT_EVALUATED", { ...integrity, kind: "not_evaluated", reasonCodes: ["NO_PROMPT_PACK"] })
    : pack.verified === true ? item("adapt.prompt_pack_signature", "READY", { ...integrity, reasonCodes: ["SELF_CHECK", "UNANCHORED", "PROMPT_PACK_NATIVE_TASKS_ONLY"] })
      : item("adapt.prompt_pack_signature", "BLOCKED", { ...integrity, kind: "evidence_untrusted", reasonCodes: ["PROMPT_PACK_UNVERIFIED"],
        nextAction: { label: "The agent's prompt pack does not verify under this workspace's keys: rebuild it (amc prompt pack build), then review again" } })];
}
