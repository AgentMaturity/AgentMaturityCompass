/**
 * A synchronous Postgres client (ADR 018 decision 5, option 1).
 *
 * The session-store contract is synchronous on purpose ("model-visible ⊆
 * logged"), and every Postgres driver is asynchronous. So the driver runs in a
 * worker thread and the caller blocks on `Atomics.wait` until the worker has
 * posted the reply. Nothing is written behind the caller's back: a call either
 * returns the server's answer or throws. A throw after the statement was sent
 * (a timeout, a lost connection, a worker that died) says the statement's
 * outcome is unknown, since a commit may have landed before the reply was lost.
 *
 * The wake protocol: each worker gets its own two-cell wake buffer, and each
 * request carries a sequence number one above the last. The worker posts the
 * reply, then stores that request's number in the cell, then notifies. A wake
 * only means "look again": the caller reads the reply from the port once the
 * cell holds its own number, and otherwise waits again, so a late notify from
 * an earlier call cannot end the wait. All the waits of one call share a
 * single deadline. A replaced worker starts a new cell and numbers from zero,
 * so nothing an old worker does can reach the new one's caller. Cell 1 is the
 * death flag: the worker sets it from its `uncaughtException` and `exit`
 * handlers and notifies, so a caller that never yields to the event loop
 * (the store's transaction() does not) still learns of the death.
 *
 * Failure is typed and closed:
 *  - no `pg` driver installed → {@link PostgresDriverMissingError}, before any
 *    worker starts (AMC does not ship `pg`; it is an optional peer, loaded the
 *    way the PKCS#11 provider loads `pkcs11js`);
 *  - connection string not from a private file, or not `sslmode=verify-full`
 *    → {@link PostgresConfigError}, before any connection is attempted;
 *  - a connection that did not authenticate with SCRAM over TLS, a lost
 *    connection, a demoted primary (SQLSTATE 25006), or no reply within the
 *    timeout → {@link PostgresUnavailableError}. On a timeout the worker is
 *    terminated, which drops the connection and aborts any open transaction;
 *    the next call starts a fresh worker, which is how appends resume after a
 *    failover promotes a new primary. A worker that dies by an uncaught throw
 *    or rejection, or by `process.exit()`, is noticed at once: a waiting caller
 *    gets the worker's own reply or an unknown outcome, and after a death
 *    between calls the next call fails once without being sent, then a fresh
 *    worker starts. A worker that ends without running those handlers (killed
 *    by `terminate()` or out of memory) raises no flag: a call waiting on it,
 *    or a next call made before the event loop delivers the worker's `error`
 *    event, waits out the timeout and reports an unknown outcome.
 */
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";
import { readUtf8 } from "../../utils/fs.js";

/** Environment variable naming the file that holds the connection string. Never the string itself. */
export const POSTGRES_URL_FILE_ENV = "AMC_POSTGRES_URL_FILE";

const DEFAULT_TIMEOUT_MS = 10_000;
/**
 * Longest single wait slice, so a worker death flagged on cell 1 is noticed promptly.
 * It bounds one race: the worker sets cell 1 and notifies after the caller read
 * cell 1 as 0 and before the caller enters `Atomics.wait` on cell 0. That notify
 * is lost and cell 0 still holds the old count, so an unsliced wait would sleep
 * to the full timeout. No test pins it; the window is too narrow to hit on demand.
 */
const DEATH_POLL_MS = 50;

class PostgresDriverMissingError extends Error {
  readonly code = "POSTGRES_DRIVER_MISSING";
  constructor(driverModule: string) {
    super(`the Postgres session store needs the optional "${driverModule}" driver, which is not installed. ` +
      `Install it next to AMC (npm install pg) or use the sqlite or jsonl session store.`);
    this.name = "PostgresDriverMissingError";
  }
}

class PostgresConfigError extends Error {
  readonly code = "POSTGRES_CONFIG";
  constructor(message: string) {
    super(message);
    this.name = "PostgresConfigError";
  }
}

type CallOutcome = "not-written" | "not-sent" | "unknown";

const OUTCOME_TEXT: Record<CallOutcome, string> = {
  "not-written": "No row was written; retry after the primary is back or promoted.",
  "not-sent": "This statement was not sent; the next call opens a fresh connection, so retry from the start of the transaction.",
  unknown: "The outcome of the statement in flight is unknown: a commit or autocommit write may have been applied. " +
    "Check before retrying (an append retried with the same event id returns the committed row)."
};

/** The store could not reach a writable primary. Says whether the failed call can have written anything. */
class PostgresUnavailableError extends Error {
  readonly code = "POSTGRES_UNAVAILABLE";
  constructor(reason: string, outcome: CallOutcome = "not-written") {
    super(`Postgres session store unavailable: ${reason}. ${OUTCOME_TEXT[outcome]}`);
    this.name = "PostgresUnavailableError";
  }
}

/** A statement the server rejected (constraint, syntax). Carries the SQLSTATE. */
export class PostgresStatementError extends Error {
  constructor(message: string, readonly sqlState: string | null) {
    super(message);
    this.name = "PostgresStatementError";
  }
}

export interface SyncPgOptions {
  /** Module specifier of a `pg`-compatible driver. Tests pass a fake; nothing reads it from env or argv. */
  readonly driverModule?: string;
  /** Per-call reply timeout. */
  readonly timeoutMs?: number;
}

export interface SyncPgResult {
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number;
}

type WorkerReply =
  | { ok: true; rows: Record<string, unknown>[]; rowCount: number | null }
  | { ok: false; unavailable: boolean; message: string; sqlState: string | null; inFlight?: boolean; stopped?: boolean };

/**
 * Read the connection string from the file named by `AMC_POSTGRES_URL_FILE`.
 * The file must not be readable by group or others (it holds a password), and
 * the URL must ask for full certificate verification.
 */
export function readPostgresUrl(): string {
  const file = process.env[POSTGRES_URL_FILE_ENV]?.trim();
  if (!file) throw new PostgresConfigError(`set ${POSTGRES_URL_FILE_ENV} to a file holding the connection string`);
  let mode: number;
  try {
    mode = statSync(file).mode;
  } catch {
    throw new PostgresConfigError(`${POSTGRES_URL_FILE_ENV} names a file that cannot be read`);
  }
  if (process.platform !== "win32" && (mode & 0o077) !== 0) {
    throw new PostgresConfigError(`${POSTGRES_URL_FILE_ENV} file must not be readable by group or others (chmod 600)`);
  }
  const url = readUtf8(file).trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PostgresConfigError("the Postgres connection string is not a URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new PostgresConfigError("the Postgres connection string must start with postgres:// or postgresql://");
  }
  if (parsed.searchParams.get("sslmode") !== "verify-full") {
    throw new PostgresConfigError("the Postgres connection string must set sslmode=verify-full (TLS with full certificate verification)");
  }
  return url;
}

let defaultDriverModule = "pg";

/**
 * Replace the driver every store opened without `pg.driverModule` uses (the
 * verifier, read paths). Code-only, like the option: nothing reads it from env
 * or argv. The contract tests point it at their fake driver.
 */
export function setDefaultPostgresDriver(driverModule: string): void {
  defaultDriverModule = driverModule;
}

function resolveDriver(driverModule: string): string {
  try {
    return createRequire(import.meta.url).resolve(driverModule);
  } catch {
    throw new PostgresDriverMissingError(driverModule);
  }
}

/**
 * The worker. Plain JS evaluated as a CommonJS worker (as Code Mode does), so it
 * runs the same from `src/` under vitest and from `dist/`.
 *
 * Authentication is checked on the driver's own connection events, which fire
 * before the driver answers them: a server asking for MD5 or a cleartext
 * password has the socket destroyed before the password is sent. A connection
 * with no SCRAM exchange, or not over TLS, is refused.
 */
const WORKER_SOURCE = String.raw`
const { workerData } = require("node:worker_threads");
const { port, shared, driverPath, connectionString } = workerData;
let Client = null;
let loadError = null;
try { ({ Client } = require(driverPath)); } catch (error) { loadError = error; }
let client = null;
function isUnavailable(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return !/^[0-9A-Z]{5}$/.test(code) || /^(08|53|57P|58)/.test(code) || code === "25006" || error?.amcPolicy === true;
}
async function connect() {
  const c = new Client({ connectionString });
  let auth = "none";
  const refuse = (kind) => () => { auth = kind; c.connection.stream?.destroy?.(); };
  c.connection.on("authenticationSASL", () => { auth = "scram"; });
  c.connection.on("authenticationMD5Password", refuse("md5"));
  c.connection.on("authenticationCleartextPassword", refuse("cleartext"));
  c.on("error", () => { if (client === c) client = null; });
  try {
    await c.connect();
  } catch (error) {
    if (auth === "md5" || auth === "cleartext") throw Object.assign(new Error("server asked for " + auth + " authentication; SCRAM is required"), { amcPolicy: true });
    throw error;
  }
  if (auth !== "scram" || c.connection.stream?.encrypted !== true) {
    await c.end().catch(() => {});
    throw Object.assign(new Error("connection did not authenticate with SCRAM over TLS"), { amcPolicy: true });
  }
  return c;
}
let pending = null;
function answer(seq, reply) {
  try {
    port.postMessage(reply);
  } catch (error) {
    port.postMessage({ ok: false, unavailable: false, message: "the reply could not be passed back from the Postgres worker: " + String(error?.message ?? error), sqlState: null });
  }
  Atomics.store(shared, 0, seq);
  Atomics.notify(shared, 0);
}
// Cell 1 tells a caller that never yields to the event loop, and so never sees
// the "error" event, that this worker is dying. Set after any reply, so a
// waiting caller still reads it.
function dying() {
  Atomics.store(shared, 1, 1);
  Atomics.notify(shared, 0);
  Atomics.notify(shared, 1);
}
// A blocked caller cannot run event listeners, so a dying worker answers it
// here, then dies anyway: its driver state is unknown.
process.on("uncaughtException", (error) => {
  if (pending !== null) {
    const seq = pending; pending = null;
    answer(seq, { ok: false, unavailable: true, inFlight: true, stopped: true, message: "the Postgres worker stopped: " + String(error?.message ?? error), sqlState: null });
  }
  dying();
  throw error;
});
// process.exit() raises no "error" event, and this handler does not run after
// the rethrow above, so both mark the cell.
process.on("exit", dying);
port.on("message", async (request) => {
  pending = request.seq;
  let reply;
  let inFlight = false;
  try {
    if (request.op === "close") {
      const c = client; client = null;
      if (c) await c.end().catch(() => {});
      reply = { ok: true, rows: [], rowCount: 0 };
    } else {
      if (loadError !== null) throw Object.assign(new Error("the Postgres driver failed to load: " + String(loadError?.message ?? loadError)), { amcPolicy: true });
      if (client === null) client = await connect();
      inFlight = true;
      const result = await client.query(request.sql, request.params);
      reply = { ok: true, rows: result.rows ?? [], rowCount: result.rowCount ?? null };
    }
  } catch (error) {
    const unavailable = isUnavailable(error);
    if (unavailable && client) { const c = client; client = null; c.end().catch(() => {}); }
    // A demoted primary (25006) refused the statement outright, so it wrote nothing.
    reply = { ok: false, unavailable, inFlight: inFlight && error?.code !== "25006", message: String(error?.message ?? error), sqlState: typeof error?.code === "string" ? error.code : null };
  }
  pending = null;
  answer(request.seq, reply);
});
`;

export class SyncPgClient {
  private readonly driverPath: string;
  private readonly timeoutMs: number;
  private worker: Worker | null = null;
  private port: MessagePort | null = null;
  private shared: Int32Array | null = null;
  private seq = 0;
  private closed = false;
  /** Why the worker died between calls; the next query reports it once. */
  private workerFailure: string | null = null;

  constructor(private readonly connectionString: string, options: SyncPgOptions = {}) {
    this.driverPath = resolveDriver(options.driverModule ?? defaultDriverModule);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  query(sql: string, params: readonly unknown[] = []): SyncPgResult {
    if (this.closed) throw new Error("SyncPgClient used after close()");
    if (this.workerFailure !== null) {
      // Fail once so a caller mid-transaction does not carry on, in autocommit, on a fresh connection.
      const why = this.workerFailure;
      this.workerFailure = null;
      throw new PostgresUnavailableError(`the Postgres worker stopped (${why}); any open transaction was aborted`, "not-sent");
    }
    const reply = this.call({ op: "query", sql, params });
    if (reply.ok) return { rows: reply.rows, rowCount: reply.rowCount ?? reply.rows.length };
    if (reply.stopped === true) this.stopWorker();
    if (reply.unavailable) throw new PostgresUnavailableError(reply.message, reply.inFlight === true ? "unknown" : "not-written");
    throw new PostgresStatementError(reply.message, reply.sqlState);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.worker !== null) {
      try {
        this.call({ op: "close" });
      } catch {
        // Closing a connection that is already gone is not an error worth surfacing.
      }
      this.stopWorker();
    }
  }

  private call(request: Record<string, unknown>): WorkerReply {
    const { port, shared } = this.ensureWorker();
    if (Atomics.load(shared, 1) === 1) {
      // The worker died between calls. Do not send on a fresh worker: a
      // transaction's BEGIN would be lost and its body would run in autocommit.
      this.stopWorker();
      throw new PostgresUnavailableError("the Postgres worker stopped; any open transaction was aborted", "not-sent");
    }
    const prevSeq = this.seq;
    const nextSeq = (prevSeq + 1) | 0;
    // Count the request only once it is sent: postMessage throws on params it
    // cannot clone, and a count the cell never reaches makes the next wait spin.
    port.postMessage({ ...request, seq: nextSeq });
    this.seq = nextSeq;
    const deadline = performance.now() + this.timeoutMs;
    while (Atomics.load(shared, 0) !== nextSeq && Atomics.load(shared, 1) !== 1) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      // Sliced, so a death flagged just before this wait began is still seen soon.
      Atomics.wait(shared, 0, prevSeq, Math.min(remaining, DEATH_POLL_MS));
    }
    const answered = Atomics.load(shared, 0) === nextSeq;
    const died = Atomics.load(shared, 1) === 1;
    // A dying worker may still have posted its own "stopped" reply.
    const message = answered || died ? receiveMessageOnPort(port) : undefined;
    if (message === undefined) {
      // The worker's state is unknown: drop it, which drops the connection and
      // aborts any transaction the server still holds open for it.
      this.stopWorker();
      const reason = died ? "the Postgres worker stopped while the statement was in flight" : `no reply within ${this.timeoutMs} ms`;
      throw new PostgresUnavailableError(reason, "unknown");
    }
    return message.message as WorkerReply;
  }

  private ensureWorker(): { port: MessagePort; shared: Int32Array } {
    if (this.worker !== null && this.port !== null && this.shared !== null) {
      return { port: this.port, shared: this.shared };
    }
    const { port1, port2 } = new MessageChannel();
    const shared = new Int32Array(new SharedArrayBuffer(8));
    this.seq = 0;
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { port: port2, shared, driverPath: this.driverPath, connectionString: this.connectionString },
      transferList: [port2]
    });
    // Without a listener a worker's error ends the host process. It arrives
    // only once no call is waiting, and must never stop a successor worker.
    worker.on("error", (error: unknown) => {
      if (this.worker !== worker) return;
      this.workerFailure = error instanceof Error ? error.message : String(error);
      this.stopWorker();
    });
    worker.unref();
    this.worker = worker;
    this.port = port1;
    this.shared = shared;
    return { port: port1, shared };
  }

  private stopWorker(): void {
    const worker = this.worker;
    this.worker = null;
    this.port?.close();
    this.port = null;
    this.shared = null;
    if (worker !== null) void worker.terminate();
  }
}
