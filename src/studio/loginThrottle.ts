import { loginWindows, type FailureWindow as Window } from "./loginWindows.js";
import { ipAllowedByCidrs, LOOPBACK_CIDRS } from "./clientAddress.js";

/**
 * Failed-login throttle shared by Studio's /auth/login and the host router's two login routes (LIVE-RUNTIME-04, D-R5).
 *
 * On an address that stands for one client (no proxy declared, or a trusted proxy named the client), the hard refusal
 * is keyed on (username, client address): 10 failures in 15 minutes refuse that pair only, so a client at another
 * address can never lock the owner out of their own address. On an address that may be a proxy's own, shared by
 * everyone behind it (AMC_TRUSTED_PROXY_HOPS set but this peer is not a trusted proxy), the pair only delays, so one
 * client cannot lock out every client behind the proxy (SR-2); there 30 failures from such addresses refuse further
 * attempts from them, so rotating addresses buys no extra guesses (SR-1). That count holds failures from untrusted
 * addresses only, so failures a trusted proxy forwards never lock anyone out (SR-11). Loopback is the exception both
 * ways: behind a same-host proxy AMC does not trust, every outside client arrives from it, so it keeps the pair refusal
 * in every mode, as one address (127.0.0.1 and ::1 share a window), and stays out of the untrusted count. On every
 * address, 30 failures for the username from any addresses add a fixed delay to every attempt for it, right or wrong;
 * that is never a refusal. Behind an undeclared proxy (hops 0) every client shares its address.
 *
 * Studio and the host supply an operator directory for login counters. Signing has its own process-local throttle.
 */
const MAX_ENTRIES = 50_000;
const LOGIN_THROTTLED_ERROR = "too many failed logins for this account from this address";
const LOGIN_THROTTLED_ACCOUNT_ERROR = "too many failed logins for this account";

type LoginGate =
  | { allowed: true; delayMs: number }
  | { allowed: false; retryAfterSeconds: number; firstRefusal: boolean; error: string };

export interface LoginThrottle {
  /** `addressTrusted`: the address stands for one client (resolveClientAddress); false when it may be a shared proxy's. */
  check(username: string, clientIp: string, addressTrusted?: boolean): LoginGate;
  fail(username: string, clientIp: string, addressTrusted: boolean): void;
  succeed(username: string, clientIp: string): void;
}

/** The window under `key` while it lasts; an expired one is dropped. */
function live(map: Map<string, Window>, key: string, at: number): Window | null {
  const entry = map.get(key);
  if (entry && entry.resetTs > at) return entry;
  if (entry) map.delete(key);
  return null;
}

/** One more failure under `key`, in a window of `windowMs` from the first. */
function countWindow(map: Map<string, Window>, key: string, at: number, windowMs: number): void {
  const entry = live(map, key, at);
  if (entry) { entry.count += 1; return; }
  if (map.size >= MAX_ENTRIES) {
    for (const [name, window] of map) if (window.resetTs <= at) map.delete(name);
    // Full of live windows: drop the oldest, so the newest failures (the attack in progress) keep counting.
    if (map.size >= MAX_ENTRIES) map.delete(map.keys().next().value as string);
  }
  map.set(key, { count: 1, resetTs: at + windowMs, refused: false });
}

const userKey = (username: string): string => username.trim().toLowerCase();
const loopback = (clientIp: string): boolean => ipAllowedByCidrs(clientIp, LOOPBACK_CIDRS);
const pairKey = (username: string, clientIp: string): string => `${userKey(username)}\u0000${loopback(clientIp) ? "loopback" : clientIp}`;

export function createLoginThrottle(options: {
  directory?: string;
  capacity?: number;
  maxPairFailures?: number;
  delayAfterUserFailures?: number;
  windowMs?: number;
  delayMs?: number;
  now?: () => number;
} = {}): LoginThrottle {
  const { maxPairFailures = 10, delayAfterUserFailures = 30, windowMs = 15 * 60_000, delayMs = 2_000, now = Date.now } = options;
  const capacity = options.capacity ?? MAX_ENTRIES;
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_ENTRIES) throw new Error("Invalid login counter capacity.");
  const update = loginWindows(options.directory, capacity);
  const count = (map: Map<string, Window>, key: string, at: number): void => countWindow(map, key, at, windowMs);
  return {
    check(username, clientIp, addressTrusted = true) {
      const at = now();
      return update<LoginGate>(pairKey(username, clientIp), userKey(username), at, ({ pairs, users, untrusted }, full) => {
        const pair = live(pairs, pairKey(username, clientIp), at);
        const user = live(users, userKey(username), at);
        const pairRefuses = addressTrusted || loopback(clientIp); // loopback keeps a window of its own in every mode (SR-11)
        const shared = pairRefuses ? null : live(untrusted, userKey(username), at);
        const pairOver = pair !== null && pair.count >= maxPairFailures;
        const userOver = user !== null && user.count >= delayAfterUserFailures;
        const refusing = pairRefuses ? (pairOver ? pair : null) : (shared !== null && shared.count >= delayAfterUserFailures ? shared : null);
        if (refusing) {
          const firstRefusal = !refusing.refused;
          refusing.refused = true;
          return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((refusing.resetTs - at) / 1000)), firstRefusal,
            error: pairRefuses ? LOGIN_THROTTLED_ERROR : LOGIN_THROTTLED_ACCOUNT_ERROR };
        }
        const retryAt = Math.max(full.pairs ?? 0, full.users ?? 0, pairRefuses ? 0 : full.untrusted ?? 0);
        if (retryAt > at) return { allowed: false, retryAfterSeconds: Math.ceil((retryAt - at) / 1000), firstRefusal: false,
          error: "Login checks are at capacity. Try again after the current window." };
        return { allowed: true, delayMs: userOver || (!pairRefuses && pairOver) ? delayMs : 0 };
      });
    },
    fail(username, clientIp, addressTrusted) {
      const at = now();
      return update(pairKey(username, clientIp), userKey(username), at, ({ pairs, users, untrusted }, full) => {
        if (!full.pairs) count(pairs, pairKey(username, clientIp), at);
        if (!full.users) count(users, userKey(username), at);
        if (!addressTrusted && !loopback(clientIp) && !full.untrusted) count(untrusted, userKey(username), at);
      });
    },
    // Per pair: the per-username count is the distributed-attack signal, and one owner login must not restart it.
    succeed(username, clientIp) {
      const pair = pairKey(username, clientIp);
      update(pair, userKey(username), now(), ({ pairs }) => { pairs.delete(pair); });
    }
  };
}

/**
 * One login attempt's admission: false after `refuse` has answered (429 with Retry-After), otherwise true once any
 * per-username delay has passed. `audit` runs on the first refusal of a window only.
 */
export async function admitLoginAttempt(throttle: LoginThrottle, input: {
  username: string;
  clientIp: string;
  addressTrusted: boolean;
  refuse: (retryAfterSeconds: number, error: string) => void;
  audit: () => unknown;
}): Promise<boolean> {
  const gate = throttle.check(input.username, input.clientIp, input.addressTrusted);
  if (!gate.allowed) {
    // The refusal is answered first: an audit write that fails must not turn a throttled attempt into anything else.
    input.refuse(gate.retryAfterSeconds, gate.error);
    if (gate.firstRefusal) await input.audit();
    return false;
  }
  if (gate.delayMs > 0) await new Promise((resolveDelay) => setTimeout(resolveDelay, gate.delayMs));
  return true;
}


/**
 * Review M3-1/M3-2: the throttle for Studio's signing re-authentication, apart from the login throttle. Signing is reached
 * only from a signed-in session, so its refusal is keyed on (user, session): failed logins from any address, loopback
 * included, never lock an approver out of signing in a session they already hold. Failed signing attempts still cap
 * password guesses per user on a counter of their own, so signing is not an unthrottled oracle: 5 failures in 15 minutes
 * refuse that session, 10 for the user across sessions refuse every session. It also counts, per user and request, the
 * failed attempts since that user's last success on the request, which the signed record carries.
 *
 * ponytail: in-memory and per process, like the login throttle above.
 */
export interface SigningThrottle {
  check(userId: string, session: string): { allowed: true } | { allowed: false; retryAfterSeconds: number; firstRefusal: boolean; error: string };
  /** One failed attempt; returns this user's failed attempts on this request since their last success there. */
  fail(userId: string, session: string, requestId: string): number;
  /** A success; returns the failed attempts it followed on this request, and clears them and the session's window. */
  succeed(userId: string, session: string, requestId: string): number;
}

export function createSigningThrottle(options: { maxSessionFailures?: number; maxUserFailures?: number; windowMs?: number; now?: () => number } = {}): SigningThrottle {
  const { maxSessionFailures = 5, maxUserFailures = 10, windowMs = 15 * 60_000, now = Date.now } = options;
  const sessions = new Map<string, Window>(), users = new Map<string, Window>(), requests = new Map<string, number>();
  const sessionKey = (userId: string, session: string) => `${userId}\u0000${session}`, requestKey = (userId: string, requestId: string) => `${userId}\u0000${requestId}`;
  const count = (map: Map<string, Window>, key: string, at: number): void => countWindow(map, key, at, windowMs);
  return {
    check(userId, session) {
      const at = now();
      const own = live(sessions, sessionKey(userId, session), at), user = live(users, userId, at);
      const refusing = own !== null && own.count >= maxSessionFailures ? { window: own, error: "too many failed signing attempts in this session" }
        : user !== null && user.count >= maxUserFailures ? { window: user, error: "too many failed signing attempts for this account" } : null;
      if (refusing === null) return { allowed: true };
      const firstRefusal = !refusing.window.refused;
      refusing.window.refused = true;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((refusing.window.resetTs - at) / 1000)), firstRefusal, error: refusing.error };
    },
    fail(userId, session, requestId) {
      const at = now();
      count(sessions, sessionKey(userId, session), at);
      count(users, userId, at);
      const key = requestKey(userId, requestId), failed = (requests.get(key) ?? 0) + 1;
      if (!requests.has(key) && requests.size >= MAX_ENTRIES) requests.delete(requests.keys().next().value as string);
      requests.set(key, failed);
      return failed;
    },
    succeed(userId, session, requestId) {
      const key = requestKey(userId, requestId), failed = requests.get(key) ?? 0;
      requests.delete(key);
      sessions.delete(sessionKey(userId, session));
      return failed;
    }
  };
}
