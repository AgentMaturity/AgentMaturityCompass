import { startReady } from "./startCode.js";
// The console's page scripts all import this module, so the shared shell (nav, status, banner) and the focusable-scroll
// fix reach their pages from here.
import "./shell.js";
import { renderNavSession, renderTopbar, reportNoAnswer, setNavBadge, showShellNotice } from "./shell.js";
import "./focusableScroll.js";
import { watchHere } from "./hereNow.js";
import { reloadWhenRestored } from "./consoleRefresh.js";
import { adoptChoices, chosen, chosenHere, useChoices } from "./choices.js";
import { trackRequest } from "./actionFeedback.js";
import { plainCode, plainErrorText } from "./plainError.js";
import { showOwnerNotices } from "./ownerNotices.js";
import { desktopPreview, windowsPreview } from "./a4Html.js";
import { COVERED, refusal } from "./look/coverRule.js";

// A sandbox can expose the property but throw when its getter runs. A page that leads to another one leaves this to that page.
export async function installConsoleWorker() {
  if (navigationPending() || window.top !== window || window.origin === "null" || !("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./assets/sw.js", { scope: "./" });
  } catch {
    // Offline access is optional.
  }
}

// Old pages have no frame to render a failed link.
if (startReady) void startReady.then(kind => {
  if (kind && globalThis.document?.body?.dataset?.look !== "new") showShellNotice(kind);
});

// Wait for pagehide before checking connectivity after a cancelled WebKit request.
let leaving = false, healthProbe, unloadingUntil = 0, departures = 0;
let departure;
function settleDeparture() {
  const previous = departure;
  departure = undefined;
  if (previous) {
    clearTimeout(previous.reminder);
    previous.notice?.remove();
    previous.resolve();
  }
}
// Some browsers emit neither navigateerror nor pageshow after Stop. Let the
// person cancel explicitly. A timer alone cannot prove a slow load was stopped.
function offerToStay(pending) {
  if (departure !== pending || leaving || typeof document === "undefined") return;
  const main = document.querySelector?.("main");
  if (!main) return;
  const notice = document.createElement("section");
  notice.className = "card shell-notice";
  notice.setAttribute("role", "status");
  notice.innerHTML = '<p>The next page is taking a while. If you stopped loading it, you can continue here.</p>' +
    '<button type="button">Stay on this page</button>';
  notice.querySelector("button").addEventListener("click", () => {
    if (departure !== pending) return;
    window.stop();
    if (departure === pending) settleDeparture();
  });
  pending.notice = notice;
  main.prepend(notice);
}

if (typeof window !== "undefined") {
  // A slow destination can outlive any timer. After a cancellable departure,
  // wait for pagehide or cancellation. Focus can return during a slow load. A canceled
  // prompt and a non-cancellable notice retain the short settling delay.
  window.addEventListener?.("beforeunload", event => {
    departures++;
    unloadingUntil = Date.now() + 1500;
    settleDeparture();
    if (event.cancelable) {
      let resolve;
      const done = new Promise(complete => { resolve = complete; });
      const pending = { done, resolve };
      departure = pending;
      pending.reminder = setTimeout(() => offerToStay(pending), 2500);
      setTimeout(() => {
        if (departure === pending && (event.defaultPrevented ||
            (typeof event.returnValue === "string" && event.returnValue !== ""))) settleDeparture();
      }, 0);
    }
    if (healthProbe !== undefined) {
      clearTimeout(healthProbe);
      healthProbe = undefined;
      checkConnectivity();
    }
  });
  window.addEventListener?.("pagehide", () => {
    departures++;
    leaving = true;
    settleDeparture();
    clearTimeout(healthProbe);
    healthProbe = undefined;
  });
  window.addEventListener?.("pageshow", () => { leaving = false; unloadingUntil = 0; settleDeparture(); });
  window.navigation?.addEventListener?.("navigateerror", settleDeparture);
}
/** `slow`: the page waited as long as it wanted to. Who asked says so, and only an AMC that has stopped gets a notice of its own. */
function checkConnectivity(slow = false) {
  if (leaving || healthProbe !== undefined) return;
  healthProbe = setTimeout(() => {
    healthProbe = undefined;
    if (!leaving && !departure) void reportNoAnswer(undefined, undefined, slow);
  }, Math.max(150, unloadingUntil - Date.now()));
}

const state = {
  adminToken: null,
  me: null,
  locked: null
};

// Background refreshes must not start new requests as the browser unloads this page.
// A cancelled navigation without pagehide can recover just like the health probe.
// A response that straddles a departure can be older than the active account,
// even when a canceled browser prompt outlasts the short unload delay.
export function navigationVersion() { return departures; }

export function navigationPending() {
  return leaving || !!departure || Date.now() < unloadingUntil;
}

// A page can finish one read and start another after the browser cancels the first.
// Wait out a possible navigation cancellation before starting more background work.
export async function waitForPage() {
  while (!leaving && navigationPending()) {
    if (departure) await departure.done;
    else await new Promise(resolve => setTimeout(resolve, Math.max(1, unloadingUntil - Date.now())));
  }
  return !leaving;
}

export function setAdminToken(token) {
  state.adminToken = token && token.length > 0 ? token : null;
}

export function getAdminToken() {
  return state.adminToken;
}

export function getCurrentUser() {
  return state.me;
}

/** The one visible line a page shows when it greys out at least one control; the hover title alone went unseen. */
export function roleGateNoteText(me) {
  if (me?.userId === "local-demo" && desktopPreview() && !windowsPreview())
    return "View-only demo. Choose Studio → Open My Workspace to use your own agents.";
  if (me?.userId === "local-demo") return "View-only demo. To use this, start your own workspace: run amc up in a terminal.";
  const roles = (me?.roles ?? []).map(role => {
    const name = plainCode(role).toLowerCase();
    return (/^[aeiou]/.test(name) ? "an " : "a ") + name;
  });
  const who = roles.length ? `You are signed in as ${new Intl.ListFormat("en").format(roles)}. ` : "";
  return who + "The grey buttons need someone with a different role.";
}

/** Write controls carry data-roles; a signed-in user without one of them sees them disabled (H3), and one line above #app says why. */
export function applyRoleGates(scope = document) {
  const roles = state.me?.roles;
  if (!Array.isArray(roles)) return; // admin-token session: the server decides
  let gated = 0;
  for (const control of scope.querySelectorAll("[data-roles]")) {
    // Studio admits local-demo only on the native task routes, with demo tools and provider restrictions.
    if (state.me.userId === "local-demo" && control.id.startsWith("nativeTask")) continue;
    const needed = control.dataset.roles.split(",");
    if (needed.some((role) => roles.includes(role))) continue;
    control.disabled = true;
    control.title = `Requires role: ${needed.join(" or ")}`;
    gated += 1;
  }
  const doc = scope.ownerDocument || scope;
  const app = doc.getElementById?.("app");
  if (gated === 0 || !app || doc.getElementById("roleGateNote")) return;
  const note = doc.createElement("p");
  note.id = "roleGateNote";
  note.className = "muted";
  note.textContent = roleGateNoteText(state.me);
  app.parentNode.insertBefore(note, app); // outside #app, so a re-render keeps it and the #app observer does not refire
}

const signInAddress = () => `./login?next=${encodeURIComponent(`${window.location.pathname.split("/").pop() || "home"}${window.location.search}`)}`;

/** A signed-out page links to sign-in, which returns here afterwards (M9). */
export function showSignIn(statusEl) {
  if (!statusEl) return;
  const link = document.createElement("a");
  link.href = signInAddress();
  link.textContent = "Sign in";
  statusEl.replaceChildren("Authentication required. ", link);
}

function buildHeaders(extraHeaders) {
  const headers = { ...(extraHeaders || {}) };
  if (state.adminToken) {
    headers["x-amc-admin-token"] = state.adminToken;
  }
  return headers;
}

function runtimeBasePrefix() {
  const path = window.location.pathname || "/";
  if (path.startsWith("/w/")) {
    const parts = path.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return `/${parts[0]}/${parts[1]}`;
    }
  }
  if (path.startsWith("/host/")) {
    return "/host";
  }
  return "";
}

export function withBase(path) {
  if (!path || typeof path !== "string") {
    return path;
  }
  if (/^https?:\/\//i.test(path) || path.startsWith("//")) {
    return path;
  }
  if (path.startsWith("/w/") || path.startsWith("/host/")) {
    return path;
  }
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const prefix = runtimeBasePrefix();
  // The sign-in of a company talks to the host, which keeps these addresses under its own API.
  if (prefix === "/host" && normalized.startsWith("/auth/")) return "/host/api" + (normalized === "/auth/owner-check" ? "/owner-check" : normalized);
  return `${prefix}${normalized}`;
}

export class ConsoleApiError extends Error {
  constructor(message, status, code, data = null) {
    super(message);
    this.name = "ConsoleApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }

  /** Shown wherever a page prints the error: plain words, never the class name or a server code (C-10). */
  toString() {
    return plainErrorText(this);
  }
}

let writes = 0, wroteAt = -Infinity;
/** Whether this page saves something now or did a moment ago. News of that change then tells the reader nothing new. */
export function justSaved() { return writes > 0 || Date.now() - wroteAt < 5000; }

async function request(path, options) {
  // While names are covered (look/cover.js) nobody can say yes or no: every write is refused that is not on its list.
  const covered = refusal(path, options);
  if (covered) {
    globalThis.window?.dispatchEvent?.(new Event("amc-covered"));
    throw new ConsoleApiError(covered, 428, COVERED);
  }
  const write = (options?.method || "GET") !== "GET";
  // A change (an approval decided, a request filed) makes the kept count of open approvals stale: ask again next time.
  if (write) { forgetPendingCount(); writes += 1; }
  const finished = trackRequest();
  try {
    const result = await requestOnce(path, options);
    if (write && result.ok) wroteAt = Date.now();
    finished(result.ok !== false);
    return result;
  } catch (error) {
    finished(false);
    throw error;
  } finally {
    if (write) writes -= 1;
  }
}

/** One window tells the others of this browser to ask whether AMC is locked. */
const otherWindows = typeof BroadcastChannel === "undefined" || typeof document === "undefined" ? null : new BroadcastChannel("amc-lock");
const askLocked = () => void requestOnce("/auth/me", { allowAuthErrors: true }).catch(() => undefined);

/** The name of the person whose sign-in is locked in this browser. */
export const lockedPerson = () => state.locked;
/** Who made the password of this sign-in, when the person has to choose an own one first. */
export const passwordMadeBy = () => state.passwordFrom;

/** Nothing of the page stays to be seen, and the page for signing in asks for the password. It comes back here afterwards. */
export function showLock(name, madeBy) {
  state.locked = name;
  state.passwordFrom = madeBy;
  state.me = null;
  if (document.body.dataset.page === "login") return undefined;
  document.body.style.display = "none";
  otherWindows?.postMessage("locked");
  window.location.replace(signInAddress());
  return new Promise(() => {}); // the page is going, so nothing in it has to deal with an answer
}

/** Only a sign-in with a password that is kept here can be locked: not the start link, the example, or a workspace of a host. */
export const canLock = (me) => Boolean(me?.nativeCsrfToken) && !me.thisComputer && me.userId !== "local-demo" && runtimeBasePrefix() === "";

/** Locks every window of this browser. Chats and plans go on. */
export async function lockAmc() {
  const { username } = state.me;
  await requestOnce("/auth/lock", { method: "POST", headers: { "content-type": "application/json" }, body: {} });
  await showLock(username);
}

async function requestOnce(path, options) {
  if (startReady) await startReady;
  let response;
  try {
    response = await fetch(withBase(path), {
      method: options?.method || "GET",
      credentials: "include",
      redirect: path.startsWith("/auth/") ? "error" : "follow",
      signal: options?.signal,
      cache: options?.cache,
      headers: buildHeaders(options?.headers),
      body: options?.body ? JSON.stringify(options.body) : undefined
    });
  } catch (error) {
    // No answer at all. One shared notice (C-06) says what is true: the health read tells a lost request from AMC having
    // stopped. The caller still sees the error.
    if (error?.name !== "AbortError") checkConnectivity(error?.name === "TimeoutError");
    throw error;
  }
  const text = await response.text();
  if (response.status === 401 && typeof document !== "undefined") {
    let answer;
    try { answer = JSON.parse(text); } catch { /* handled below */ }
    if (answer?.code === "LOCKED" || answer?.code === "OWN_PASSWORD_FIRST") await showLock(answer.username, answer.madeBy);
  }
  // A session that ended mid-visit: one sign-in prompt instead of each page's own error (C-11). /auth/me asks on purpose.
  if (response.status === 401 && state.me && (!options?.allowAuthErrors || path === "/auth/me")
      && path !== "/auth/login" && path !== "/auth/owner-check") {
    const limited = state.me.thisComputer;
    state.me = null;
    globalThis.window?.dispatchEvent?.(new Event("amc-session-ended"));
    showShellNotice(limited ? "linkDone" : "signedOut");
    if (typeof document !== "undefined") {
      if (document.body) document.body.dataset.session = "none";
      renderNavSession(document, null);
    }
  }
  let parsed;
  try { parsed = text ? JSON.parse(text) : {}; }
  catch { throw new ConsoleApiError("Studio returned an unreadable response. Refresh the task status before trying another action.", response.status, "INVALID_RESPONSE"); }
  if (!response.ok) {
    if (options?.allowAuthErrors && (response.status === 401 || response.status === 403)) {
      return {
        ok: false,
        status: response.status,
        data: parsed,
        error: parsed.error || `HTTP ${response.status}`
      };
    }
    const error = new ConsoleApiError(typeof parsed.error === "string" ? parsed.error : `HTTP ${response.status}`,
      response.status, typeof parsed.code === "string" ? parsed.code : "HTTP_ERROR", parsed);
    if (response.status === 429) error.retryAfterSeconds = Number(response.headers.get("retry-after"));
    throw error;
  }
  recordClaims(parsed, path);
  return {
    ok: true,
    status: response.status,
    data: parsed
  };
}

// A secondary project request can retire the whole editor even if its panel
// normally treats an unavailable response as optional.
let projectFailure;
export function onProjectRequestFailure(listener) {
  projectFailure = listener;
}

// P0-23: result routes carry claim fields beside a result or a `claim` on each list item.
const claimListeners = new Set();

export function onClaims(listener) {
  claimListeners.add(listener);
}

function recordClaims(body, path) {
  if (!body || typeof body !== "object" || claimListeners.size === 0) return;
  const claims = typeof body.claimKind === "string" ? [body] : [];
  const holder = body.data && typeof body.data === "object" ? body.data : body;
  for (const value of Object.values(holder)) {
    if (Array.isArray(value)) claims.push(...value.map((item) => item?.claim).filter((claim) => typeof claim?.claimKind === "string"));
  }
  if (claims.length > 0) for (const listener of claimListeners) listener(claims, path);
}

export async function firstOwnerStatus() {
  const result = await request("/auth/first-owner", { allowAuthErrors: true, cache: "no-store" });
  return result.data?.setup ?? "closed";
}

export async function checkOwner(body) {
  const result = await request("/auth/owner-check", body ?
    { method: "POST", headers: { "content-type": "application/json" }, body } :
    { allowAuthErrors: true, cache: "no-store" });
  return result.ok ? result.data : null;
}

export async function login(params) {
  if (params?.setupCode) {
    const made = await request("/auth/first-owner", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { username: params.username, password: params.password, code: params.setupCode }
    });
    if (made.status !== 201 || made.data?.created !== true) {
      throw new ConsoleApiError("AMC could not confirm account creation.", made.status, "INVALID_RESPONSE");
    }
    params.onCreated?.();
  }
  if (params?.pairingCode) {
    await request("/pair/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { code: params.pairingCode }
    });
  }
  const response = await request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: {
      username: params.username,
      password: params.password,
      ...(params.setupCode ? { ownerSetup: params.setupCode } : {})
    }
  });
  if (response.status === 202 && response.data.check) return { check: true };
  const me = await whoami();
  if (response.data?.ok !== true || !me?.userId || response.data.user?.userId !== me.userId)
    throw new ConsoleApiError("AMC could not confirm the account.", response.status, "ACCOUNT_CHANGED");
  return me;
}

export async function logout() {
  const result = await request("/auth/logout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: {}
  });
  state.me = null;
  if (result.data?.chatGPTRevoked === false) window.alert("Signed out of Studio. OpenAI did not confirm revocation. Disconnect AMC in your ChatGPT settings.");
}

let restoreBound = false;
export async function whoami() {
  const result = await request("/auth/me", {
    allowAuthErrors: true
  });
  const body = typeof document === "undefined" ? null : document.body;
  state.me = result.ok ? result.data.user ?? result.data : null; // a host puts the person into "user"
  if (body && state.me?.settings) adoptChoices(state.me.settings);
  if (body && state.me?.userId === "local-demo" && state.me.a4Preview !== true) document.getElementById?.("a4NavLink")?.setAttribute("hidden", "");
  if (body && !result.ok && !getAdminToken()) body.dataset.session = "none";
  if (body && result.ok) delete body.dataset.session;
  if (body && canLock(state.me)) {
    watchHere({ minutes: () => chosen("privacy.lock-after"),
      // Without an answer the next one counts. The notice about the connection says the rest.
      tell: () => void requestOnce("/auth/here", { method: "POST", headers: { "content-type": "application/json" }, body: {} }).catch(() => undefined),
      look: askLocked });
    otherWindows.onmessage = askLocked;
  }
  if (body) showOwnerNotices(state.me, (seen) => apiPost("/users/notices/read", { seen }));
  // Standalone pages such as A4 use the shared session client without loading app.js.
  // Pin the first reader. A later session lookup must never reassign an existing draft.
  if (!restoreBound && body && state.me?.userId && typeof globalThis.window?.addEventListener === "function") {
    restoreBound = true;
    reloadWhenRestored({ page: body.dataset.page, userId: state.me.userId, signedIn: whoami, currentUser: getCurrentUser });
  }
  // A page of the new look shows the person and the number of open approvals itself (look/frame.js).
  if (typeof document !== "undefined" && body?.dataset.look !== "new") {
    const signOut = () => logout().then(() => window.location.assign("./login"), () => window.location.assign("./login"));
    renderNavSession(document, state.me, signOut);
    // Pages with their own script get the top bar here (C-15); app.js redraws its own, so an existing bar is left alone.
    if (!document.querySelector("main .topbar")) renderTopbar(document, state.me, signOut);
    // A successful sign-in immediately navigates away. Start the optional badge read on the destination page.
    if (body?.dataset.page !== "login") pendingApprovalCount().then((count) => setNavBadge(document, "./approvals", count), () => undefined);
  }
  return state.me;
}

const APPROVER_ROLES = ["APPROVER", "OWNER", "AUDITOR"];
const PENDING_KEY = "amc-pending-approvals";
let pending = null;

/** The signed-in person's outstanding decisions. Hide the badge if AMC cannot check the full list. */
export function pendingApprovalCount() {
  const me = state.me;
  if (!me || me.userId === "local-demo" || !(me.roles || []).some((role) => APPROVER_ROLES.includes(role))) return Promise.resolve(null);
  const agent = new URLSearchParams(window.location.search).get("agent") || "default";
  try {
    // A reload asks Studio again: the person reloads because they expect the current count.
    const reloaded = performance.getEntriesByType("navigation")[0]?.type === "reload";
    const kept = reloaded ? null : JSON.parse(sessionStorage.getItem(PENDING_KEY) || "null");
    if (kept && kept.user === me.userId && kept.agent === agent && Date.now() - kept.at < 60_000) return Promise.resolve(kept.count);
  } catch { /* no storage: ask Studio */ }
  if (pending) return pending;
  const reading = countPending(agent).then((count) => {
    if (pending !== reading) return count;
    try { sessionStorage.setItem(PENDING_KEY, JSON.stringify({ user: me.userId, agent, at: Date.now(), count })); } catch { /* no storage */ }
    return count;
  }, () => null);
  pending = reading;
  return pending;
}

export function forgetPendingCount() {
  pending = null;
  try { sessionStorage.removeItem(PENDING_KEY); } catch { /* no storage */ }
}

async function countPending() {
  return (await itemsForMe())?.length ?? null;
}

/** What waits for a decision of the signed-in person. null: AMC cannot say it completely now. */
export async function itemsForMe() {
  if (leaving || healthProbe !== undefined) return null;
  const { data } = await apiGet("/api/v1/console/waiting");
  if (!data?.person || !Array.isArray(data.items) || !data.sources ||
      Object.values(data.sources).some(status => status === "partly" || status === "unavailable")) return null;
  return data.items.filter(item => item.you === "decide" && !item.stopped);
}

export async function apiGet(path, options) {
  if (navigationPending() && !await waitForPage()) throw new DOMException("Page closed", "AbortError");
  const result = await request(path, { signal: options?.signal });
  return result.data;
}

/** Native task writes use the authenticated inspection token, never a URL credential. */
export async function apiNativeRequest(path, options = {}) {
  // The channel test uses native admission but keeps its bare dispatch response.
  if (path === "/integrations/test" && options.method === "POST") {
    return apiPost(path, options.body, { signal: options.signal, expectStatus: 200 });
  }
  const memoryRemoval = options.method === "DELETE" && /^\/api\/v1\/memory\?agentId=[a-z0-9_-]+$/.test(path);
  const ownerSetup = options.method === "POST" && (path === "/api/v1/memory/review" || path === "/api/v1/agents/proposals" || path === "/api/v1/policy/approval/init" || path === "/api/v1/policy/approval/edit" || path === "/api/v1/policy/drift/init" || path === "/api/v1/policy/agent-rules" || path === "/api/v1/policy/allowed-ais" || path === "/api/v1/policy/working-rules" || path === "/api/v1/policy/ai-rules" || path === "/api/v1/policy/settings");
  const sources = (options.method === "POST" && path === "/api/v1/compliance/regulatory/check")
    || ((options.method ?? "GET") === "GET" && path === "/api/v1/compliance/regulatory/changes");
  const details = /^\/api\/v1\/agents\/[a-z0-9_-]+\/(?:details|tests-plan|score-limits)$/.test(path);
  if (!memoryRemoval && !ownerSetup && !((options.method ?? "GET") === "GET" && /^\/api\/v1\/policy\/allowed-ais(?:\?|$)/.test(path)) && !sources && !details && !/^\/api\/v1\/(?:native-tasks|chats|copies|program-chats|a4|about-you|settings|instructions|told|skills|hooks|addons|key-program|bring|account|mcp|fence|keeping|program-passes|policy\/signatures|approvals\/standing|changes|folders|computer|helper-kinds|other-programs|setups|schedules)(?:[/?]|$)/.test(path)) throw new Error("Invalid native task API path");
  const method = options.method || "GET";
  if (method === "GET" && navigationPending() && !await waitForPage()) throw new DOMException("Page closed", "AbortError");
  const headers = {};
  if (method !== "GET") {
    if (!state.adminToken && (typeof options.nativeCsrfToken !== "string" || !options.nativeCsrfToken)) {
      throw new ConsoleApiError("Refresh task setup before submitting an action.", 403, "NATIVE_CSRF_REQUIRED");
    }
    headers["content-type"] = "application/json";
    headers["x-amc-native-intent"] = "task-workspace-v1";
    if (options.nativeCsrfToken) headers["x-amc-native-csrf"] = options.nativeCsrfToken;
  }
  const result = await request(path, { method, headers, body: options.body, signal: options.signal, cache: "no-store" })
    .catch(error => {
      if (path.startsWith("/api/v1/a4/projects/") || (method === "POST" && path === "/api/v1/a4/projects")) {
        projectFailure?.(path, error, options.body?.clientRequestId);
      }
      throw error;
    });
  if (result.data?.ok !== true || !Object.prototype.hasOwnProperty.call(result.data, "data")) {
    throw new ConsoleApiError("Studio returned an unsupported task response. Refresh status before another action.", result.status, "INVALID_RESPONSE");
  }
  return result.data.data;
}

/** What the account keeps now counts on this page and in this browser. No copy of what only the account keeps, such as the person's own questions. */
export function adoptView(view) {
  state.me = { ...state.me, settings: Object.fromEntries(view.settings.filter(one => one.page && (one.from !== "default" || one.start !== undefined)).map(one => [one.id, one.value])) };
  adoptChoices(state.me.settings);
  window.dispatchEvent(new CustomEvent("amc-person-changed")); // the frame draws the sign of the person again
}

/**
 * Keeps what the person chose in AMC's settings: on this page and in this browser at once, and in the account when there
 * is one. An account that never kept a setting also gets what this browser holds. Returns what the account keeps now, or
 * null without an account.
 */
export async function keepChoices(values) {
  const before = chosenHere(), { settings, nativeCsrfToken } = state.me ?? {};
  useChoices(values);
  if (settings === undefined) return null;
  const save = (some) => apiNativeRequest("/api/v1/settings", { method: "PATCH", nativeCsrfToken, body: { values: some } });
  try {
    if (settings === null && Object.keys(before).length > 0) await save(before); // on its own, so that taking the change back leaves these
    const view = await save(values);
    adoptView(view);
    return view;
  } catch (error) {
    adoptChoices(before);
    throw error;
  }
}

/** A file a read route returns as a download (Content-Disposition), saved by the browser under the name it gives. */
export async function apiDownload(path) {
  if (startReady) await startReady;
  const response = await fetch(withBase(path), { credentials: "include", headers: buildHeaders(), cache: "no-store" });
  if (!response.ok) {
    const text = await response.text();
    let error = `HTTP ${response.status}`;
    try { error = JSON.parse(text).error || error; } catch { /* not JSON */ }
    throw new ConsoleApiError(error, response.status, "HTTP_ERROR");
  }
  const named = /filename="([A-Za-z0-9._-]+)"/.exec(response.headers.get("content-disposition") || "");
  const name = named ? named[1] : "amc-export";
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

export async function apiPost(path, body, options = {}) {
  const headers = { "content-type": "application/json" };
  // Case reviews and approval decisions share the authenticated browser boundary.
  // Bootstrap admin uses its explicit header; cookie actors need the session proof.
  if (path === "/integrations/test" || path === "/audit/binder/preview" || path === "/audit/binder/export" || /^\/approvals\/(?:[^/]+\/(?:approve|deny)|requests\/[^/]+\/(?:decide|cancel))$/.test(path)) {
    headers["x-amc-native-intent"] = "task-workspace-v1";
    if (!state.adminToken) {
      if (!state.me?.nativeCsrfToken) await whoami();
      if (state.me?.userId === "local-demo") throw new ConsoleApiError("Sign in with an authorized identity to decide approvals. Demo sessions cannot approve tools.", 403, "NATIVE_DEMO_APPROVAL_REFUSED");
      if (!state.me?.nativeCsrfToken) throw new ConsoleApiError("Sign in again before deciding an approval.", 403, "NATIVE_CSRF_REQUIRED");
      headers["x-amc-native-csrf"] = state.me.nativeCsrfToken;
    }
  }
  const result = await request(path, {
    method: "POST",
    headers,
    body: body || {},
    signal: options.signal
  });
  if (options.expectStatus && result.status !== options.expectStatus) {
    throw new ConsoleApiError("Check the record before trying again.", result.status, "INVALID_RESPONSE");
  }
  return result.data;
}

export async function apiPatch(path, body) {
  const result = await request(path, { method: "PATCH", headers: { "content-type": "application/json" }, body });
  return result.data;
}
