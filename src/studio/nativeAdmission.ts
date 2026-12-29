import { isHostedTraceRead } from "./projectTraceReadPaths.js";
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { sessionFromRequest } from "../auth/authApi.js";
import type { SessionPayload } from "../auth/sessionTokens.js";
import { ownNetworks } from "../pairing/ownNetworks.js";

export const NATIVE_INTENT_HEADER = "x-amc-native-intent";
export const NATIVE_INTENT_VALUE = "task-workspace-v1";
export const NATIVE_CSRF_HEADER = "x-amc-native-csrf";

/** The actor must come from current tracked-session/admin authentication, never request JSON. */
export interface NativeAdmissionActor {
  readonly thisComputer?: true;
  readonly isAdmin: boolean;
  readonly userId: string | null;
  readonly nativeCsrfToken: string | null;
}

export class NativeAdmissionError extends Error {
  constructor(readonly statusCode: 401 | 403, readonly code: string, message: string) {
    super(message);
    this.name = "NativeAdmissionError";
  }
}

/** Admit the current local human payload before applying each route's browser and role checks. */
export function requireTrackedLocalHuman(
  session: ReturnType<typeof sessionFromRequest>,
  errorCode: "SESSION_REQUIRED" | "REVIEW_LOGIN"
): SessionPayload {
  const { ok, payload, authSource } = session;
  if (!ok || !payload || authSource !== "LOCAL_USER" || payload.userId === "local-demo" || payload.roles.includes("AGENT")) {
    throw new NativeAdmissionError(403, errorCode, "A tracked local human session is required.");
  }
  return payload;
}

/** Domain-separated proof derived from the existing signed session nonce, not a bearer credential. */
export function nativeCsrfTokenForSession(payload: Pick<SessionPayload, "nonce">): string {
  return createHash("sha256").update("amc-native-studio-csrf-v1\0").update(payload.nonce).digest("hex");
}

export function canonicalOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash
      || parsed.pathname !== "/" || /[\x00-\x20\x7f]/.test(value)) return null;
    return parsed.origin;
  } catch { return null; }
}

/** Trusted bind/configuration values only. Forwarded headers never add an allowed origin. Listening on every address means this computer and its own addresses in its networks. */
export function nativeAllowedBrowserOrigins(host: string, port: number, extra: readonly string[] = []): readonly string[] {
  const bareHost = host.replace(/^\[|\]$/g, "").toLowerCase();
  const here = ["127.0.0.1", "localhost", "::1"];
  const hosts = here.includes(bareHost) ? here : bareHost === "0.0.0.0" ? [bareHost, ...here, ...ownNetworks().map(({ address }) => address)] : [bareHost];
  const candidates = [...hosts.map(value => `http://${value.includes(":") ? `[${value}]` : value}:${port}`), ...extra];
  const origins = candidates.map(canonicalOrigin);
  if (origins.some(value => value === null)) throw new Error("Native browser origins must be explicit HTTP(S) origins without credentials or URL paths.");
  return Object.freeze([...new Set(origins.filter((value): value is string => value !== null))]);
}

/** Native task routes, since P1-56 A4 Forge routes, a person's own page, and what only an owner does: all carry a human principal through native admission. */
export function isNativeStudioPath(pathname: string): boolean {
  return pathname === "/api/v1/policy/allowed-ais" || pathname === "/api/v1/program-chats" || pathname.startsWith("/api/v1/program-chats/")
    || pathname === "/api/v1/mcp/servers" || pathname === "/api/v1/native-tasks" || pathname.startsWith("/api/v1/native-tasks/")
    || pathname === "/api/v1/a4" || pathname.startsWith("/api/v1/a4/")
    || pathname === "/api/v1/about-you" || pathname.startsWith("/api/v1/about-you/")
    || pathname === "/api/v1/approvals/standing" || pathname.startsWith("/api/v1/approvals/standing/")
    || pathname === "/api/v1/changes" || pathname.startsWith("/api/v1/changes/")
    || pathname === "/api/v1/copies" || pathname.startsWith("/api/v1/copies/")
    || pathname === "/api/v1/folders/here"
    || pathname === "/api/v1/chats" || pathname.startsWith("/api/v1/chats/")
    || pathname === "/api/v1/settings" || pathname.startsWith("/api/v1/settings/") || pathname.startsWith("/api/v1/fence/") || isOwnAccountPath(pathname)
    || pathname === "/api/v1/told" || pathname === "/api/v1/instructions" || isOwnerPath(pathname);
}

/** Where people change their own account, and an owner the rules for all of them: these routers get the sign-in itself. */
export function isOwnAccountPath(pathname: string): boolean {
  return ["/api/v1/account/password", SECOND_STEP_PATH, `${SECOND_STEP_PATH}/off`, SIGN_IN_RULES_PATH, ...OWNER_FOR_PEOPLE_PATHS].includes(pathname);
}
export const SECOND_STEP_PATH = "/api/v1/account/second-step";
export const SIGN_IN_RULES_PATH = "/api/v1/account/sign-in-rules";
export const SIGNATURE_NAME_PATH = "/api/v1/account/name-for-signatures";
/** What an owner does for one person: when the account ends, who answers while somebody is away, and a mistake in the name for signatures. */
export const OWNER_FOR_PEOPLE_PATHS: readonly string[] = ["/api/v1/account/ends", "/api/v1/account/lent", SIGNATURE_NAME_PATH];

/** The skills and add-ons of this computer, the hooks of this folder, its way out, bringing things from another program, the steps with a tool program, copies of the workspace, putting files back, a commit, a pull request, the checks, the trusted folders, the text of the folder's instruction files, passes for programs, a draft of rules for an organisation, which acts need a signature, and the repair of this AMC: Studio hands these routers the owner who signed in. */
export function isOwnerPath(pathname: string): boolean {
  return pathname === "/api/v1/changes/put-back" || pathname === "/api/v1/changes/commit" || pathname === "/api/v1/changes/checks" || pathname === "/api/v1/changes/checks/add" || pathname === "/api/v1/changes/pull-request"
    || pathname === "/api/v1/copies/work" || pathname === "/api/v1/copies/take-over" || pathname === "/api/v1/copies/remove"
    || pathname === "/api/v1/folders" || pathname === "/api/v1/folders/trust" || pathname === "/api/v1/folders/start" || pathname === "/api/v1/folders/end" || pathname === "/api/v1/folders/key" || pathname === "/api/v1/skills" || pathname.startsWith("/api/v1/skills/")
    || pathname === "/api/v1/hooks" || pathname.startsWith("/api/v1/hooks/") || pathname === "/api/v1/addons" || pathname.startsWith("/api/v1/addons/")
    || pathname === "/api/v1/key-program" || pathname === "/api/v1/setups" || pathname === "/api/v1/setups/remove"
    || pathname === "/api/v1/other-programs" || pathname === "/api/v1/other-programs/remove"
    || pathname === "/api/v1/helper-kinds" || pathname === "/api/v1/helper-kinds/switch" || pathname === "/api/v1/helper-kinds/claude-code"
    || /^\/api\/v1\/agents\/[^/]+\/(?:details|tests-plan|score-limits)$/.test(pathname) || pathname === "/api/v1/schedules" || pathname === "/api/v1/schedules/step"
    || pathname === "/api/v1/schedules/all"
    || pathname === "/api/v1/bring" || pathname.startsWith("/api/v1/bring/")
    || pathname.startsWith("/api/v1/mcp/servers/")
    || pathname.startsWith("/api/v1/keeping/")
    || pathname.startsWith("/api/v1/instructions/")
    || pathname === "/api/v1/program-passes" || pathname.startsWith("/api/v1/program-passes/")
    || pathname === "/api/v1/account/network" || pathname === "/api/v1/account/network/try" || pathname === "/api/v1/account/network/devices"
    || pathname === "/api/v1/account/organisation/draft" || pathname === "/api/v1/account/organisation/draft/open"
    || pathname.startsWith("/api/v1/computer/") || pathname === "/api/v1/policy/signatures" || pathname === "/api/v1/passports/file";
}

/** Where an `a4_comment` session credential is admitted: every A4 read, and posting a comment. Nothing else. */
export function isA4CommentScopeRoute(pathname: string, method: string): boolean {
  const verb = method.toUpperCase();
  return (pathname === "/api/v1/a4" || pathname.startsWith("/api/v1/a4/"))
    && (verb === "GET" || (verb === "POST" && /^\/api\/v1\/a4\/projects\/[^/]+\/comments$/.test(pathname)));
}

/** Existing aliases all reach the same signed approval engine; none is a weaker granting path. */
export function isNativeApprovalMutationPath(pathname: string, method: string): boolean {
  return method.toUpperCase() === "POST"
    && /^\/approvals\/(?:[^/]+\/(?:approve|deny)|requests\/[^/]+\/(?:decide|cancel))$/.test(pathname);
}

export function isSignedObservation(pathname: string, method: string) {
  return method.toUpperCase() === "POST" &&
    (pathname === "/api/v1/compliance/regulatory/check" || pathname === "/api/v1/watch/profiler/event");
}

export function isOwnerSetupWrite(pathname: string, method: string): boolean {
  return method.toUpperCase() === "POST" && (pathname === "/api/v1/fleet/quiet" || pathname === "/api/v1/memory/review" || pathname === "/api/v1/agents/proposals" || pathname === "/api/v1/policy/approval/init" || pathname === "/api/v1/policy/approval/edit" || pathname === "/api/v1/policy/drift/init" || pathname === "/api/v1/policy/allowed-ais" || pathname === "/api/v1/policy/working-rules" || pathname === "/api/v1/policy/ai-rules" || pathname === "/api/v1/policy/agent-rules" || pathname === "/api/v1/policy/settings");
}

export function isNativeProtectedPath(pathname: string, method: string): boolean {
  return pathname === "/integrations/test" || isSignedObservation(pathname, method) || isNativeStudioPath(pathname) || isNativeApprovalMutationPath(pathname, method) || isHostedTraceRead(pathname, method)
    || isOwnerSetupWrite(pathname, method)
    || (pathname === "/api/v1/memory" && method.toUpperCase() === "DELETE");
}

function sameProof(actual: string | undefined, expected: string | null): boolean {
  if (actual === undefined || expected === null || !/^[a-f0-9]{64}$/.test(actual) || !/^[a-f0-9]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
}

/**
 * Browser boundary for native routes; role and run ownership checks remain mandatory at each handler.
 * A hosted router applies the same check before preserving Origin/Host for the inner Studio server.
 */
export function assertNativeBrowserAdmission(options: {
  readonly req: Pick<IncomingMessage, "headers" | "method">;
  readonly actor: NativeAdmissionActor;
  readonly allowedOrigins: readonly string[];
}): void {
  const { req, actor } = options;
  if (!actor.isAdmin && (!actor.userId || actor.nativeCsrfToken === null)) {
    throw new NativeAdmissionError(401, "NATIVE_HUMAN_AUTH_REQUIRED", "Native tasks require an authenticated human workspace session or an explicit admin token.");
  }
  const method = (req.method ?? "GET").toUpperCase();
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  const origin = req.headers.origin;
  const allowed = new Set(options.allowedOrigins);
  const host = req.headers.host;
  // Cookie reads include the CSRF/bootstrap response: an arbitrary DNS-rebinding Host must not read it.
  if ((!actor.isAdmin || origin !== undefined) && (!host || !options.allowedOrigins.some(value => new URL(value).host === host))) {
    throw new NativeAdmissionError(403, "NATIVE_HOST_DENIED", "Native browser requests require the configured Studio host.");
  }
  if (origin !== undefined) {
    const canonical = typeof origin === "string" ? canonicalOrigin(origin) : null;
    if (canonical === null || canonical !== origin || !allowed.has(canonical) || new URL(canonical).host !== host) {
      throw new NativeAdmissionError(403, "NATIVE_ORIGIN_DENIED", "Native browser requests must come from the same configured Studio origin.");
    }
  }
  if (!mutation) return;
  if (req.headers[NATIVE_INTENT_HEADER] !== NATIVE_INTENT_VALUE) {
    throw new NativeAdmissionError(403, "NATIVE_INTENT_REQUIRED", "Native mutations require the explicit task-workspace intent header.");
  }
  if (!actor.isAdmin) {
    if (origin === undefined) throw new NativeAdmissionError(403, "NATIVE_ORIGIN_REQUIRED", "Cookie-authenticated native mutations require a same-origin browser request.");
    const proof = req.headers[NATIVE_CSRF_HEADER];
    if (!sameProof(typeof proof === "string" ? proof : undefined, actor.nativeCsrfToken)) {
      throw new NativeAdmissionError(403, "NATIVE_CSRF_REQUIRED", "Refresh the authenticated native workspace before submitting a mutation.");
    }
  }
}

/** A local demonstration session's broad UI roles cannot authorize provider credentials or real tools. */
export function assertNativeExecutionIdentity(options: {
  readonly actor: NativeAdmissionActor;
  readonly provider: string;
  readonly detached?: boolean;
  readonly tools: "none" | "workspace" | "web";
}): void {
  if (!options.actor.isAdmin && !options.actor.userId) {
    throw new NativeAdmissionError(401, "NATIVE_HUMAN_AUTH_REQUIRED", "Native tasks require an authenticated human workspace session.");
  }
  if (options.actor.thisComputer && (options.tools !== "none" || options.detached)) {
    throw new NativeAdmissionError(403, ACCOUNT_NEEDED.code, ACCOUNT_NEEDED.error);
  }
  if (options.actor.userId === "local-demo" && (options.provider !== "stub" || options.tools !== "none")) {
    throw new NativeAdmissionError(403, "NATIVE_DEMO_EXECUTION_DENIED", "Sign in as an existing workspace user to run a live model or workspace tools. The local demo permits only stub with no tools.");
  }
}

/** UI demo roles are not an authenticated reviewer's authority to sign a decision or alter its lifecycle. */
export function assertNativeApprovalIdentity(actor: NativeAdmissionActor): void {
  if (!actor.isAdmin && !actor.userId) {
    throw new NativeAdmissionError(401, "NATIVE_HUMAN_AUTH_REQUIRED", "Approval decisions require an authenticated workspace reviewer.");
  }
  if (actor.userId === "local-demo") {
    throw new NativeAdmissionError(403, "NATIVE_DEMO_APPROVAL_DENIED", "Sign in as an existing authorized reviewer before deciding or cancelling an approval. Demo roles do not grant approval authority.");
  }
}

export const ACCOUNT_NEEDED = { ok: false, code: "ACCOUNT_NEEDED", error: "This needs an account, so that AMC knows who decided." } as const;

/** Exact methods and paths only. An added handler gets no access by default. */
const THIS_COMPUTER_ROUTES = [
  // Identity, signing in, signing out and public probes.
  /^GET \/(?:auth\/(?:me|first-owner|owner-check|organisation)|healthz?|readyz)$/,
  /^POST \/auth\/(?:start|login|logout|first-owner|owner-check)$/,
  // Home reads in app.js and the project picker.
  /^GET \/(?:agents|status|benchmarks\/stats|industry-packs\/list|onboarding\/status|api\/v1\/a4\/(?:projects|options))$/,
  // The settings with what AMC came with, and what an AI takes of them. This browser keeps the changes until there is an account.
  /^GET \/api\/v1\/settings(?:\/chat)?$/,
  // About you, in the file that the terminal uses too. The handler checks that the browser is on this computer.
  /^(?:GET|PATCH|DELETE) \/api\/v1\/about-you$/,
  /^PUT \/api\/v1\/about-you\/(?:always|way)$/,
  /^GET \/api\/v1\/about-you\/used$/,
  /^POST \/api\/v1\/about-you\/(?:lines|signals|asked\/[a-f0-9]{32})$/,
  /^(?:PATCH|DELETE) \/api\/v1\/about-you\/lines\/[a-f0-9]{32}$/,
  // The rules of the organisation on this computer.
  /^GET \/api\/v1\/account\/organisation$/,
  // What the open folder brings along: names only. The yes needs an account.
  /^GET \/api\/v1\/folders\/here$/,
  // Which ways out of this computer are open, without the names of the places. What went out stays closed.
  /^GET \/api\/v1\/leaves$/,
  // What AMC knows about an agent, as small cards: numbers and names of agents, nothing from a chat. Every step on a card has its own check.
  /^GET \/api\/v1\/surfaces(?:\/[a-z0-9]{2,8})?$/,
  // The chat list, choices, words and recorded history.
  /^GET \/api\/v1\/native-tasks(?:\/(?:options|[a-f0-9]{64}(?:\/(?:timeline|live|memory))?))?$/,
  // The words of a PDF for a message. Whoever may write in the chat may ask for them, and AMC keeps nothing of the file.
  /^POST \/api\/v1\/native-tasks\/pdf-words$/,
  // Chat actions only. The body and stored task get their own execution checks.
  /^POST \/api\/v1\/native-tasks(?:\/[a-f0-9]{64}\/(?:turn|cancel|release|resume|shorten|go-past|fork|title|archive|verify))?$/,
  // Choose an AI before an account exists. Each handler checks the live person.
  /^POST \/api\/v1\/a4\/connections\/(?:keys|local-models|chatgpt)$/
];
export function isThisComputerRoute(pathname: string, method: string, rawUrl?: string): boolean {
  if (rawUrl !== undefined && rawUrl.split("?")[0] !== pathname) return false;
  return THIS_COMPUTER_ROUTES.some(route => route.test(method + " " + pathname));
}
