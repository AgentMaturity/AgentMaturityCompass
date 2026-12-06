/**
 * A `pg`-shaped driver for the "SyncPgClient wake handling" tests in
 * tests/postgresSessionEventStore.test.ts. It runs inside the SyncPgClient
 * worker and reaches the wake cell through workerData, so it can wake the
 * blocked caller without posting a reply: the stray wake a late
 * `Atomics.notify` from an earlier call produces on a loaded machine.
 *
 * It only ever notifies the cell and never writes to it. Under the client's
 * sequence protocol the worker's own reply path is the only writer: the cell
 * holding the caller's sequence number means "your reply is on the port", so
 * a foreign write would forge a reply instead of simulating a stray wake.
 *
 * SQL it understands (the text is a command, not SQL):
 *   ECHO <tag>   answers at once with [{ tag, threadId }], threadId = this
 *                worker's id, so a test can tell a fresh worker from the old one
 *   SPAM <tag>   notifies the cell every millisecond. It answers
 *                [{ tag, woken, ticks }] once it has made progress, not after a
 *                fixed time: at least MIN_TICKS ticks and one notify that woke
 *                the waiting caller. After MAX_TICKS it answers anyway, so a
 *                broken client fails an assertion instead of hanging.
 *   HANG         the same notifies, and never answers
 *   UNCLONEABLE  answers a row holding a function, which the worker cannot
 *                post back to the caller
 *   THROW_LATER  answers [] at once, then throws from a timer: the worker dies
 *                with no request in flight
 *   CRASH        never answers, and throws from a timer: the worker dies while
 *                the caller waits
 *   EXIT         answers [] at once, then calls process.exit from a timer: the
 *                worker ends with no request in flight and no "error" event
 *   EXIT_MIDCALL never answers, and calls process.exit from a timer: the worker
 *                ends while the caller waits
 */
const { threadId, workerData } = require("node:worker_threads");
const { EventEmitter } = require("node:events");

const shared = workerData.shared;
const MIN_TICKS = 6;
const MAX_TICKS = 5_000;

function spam(onTick) {
  const progress = { ticks: 0, woken: 0 };
  const timer = setInterval(() => {
    progress.ticks += 1;
    progress.woken += Atomics.notify(shared, 0);
    onTick?.(progress, () => clearInterval(timer));
  }, 1);
}

function spamUntilProgress() {
  return new Promise((resolve) => {
    spam((progress, stop) => {
      const done = progress.ticks >= MIN_TICKS && progress.woken > 0;
      if (!done && progress.ticks < MAX_TICKS) return;
      stop();
      resolve({ woken: progress.woken, ticks: progress.ticks });
    });
  });
}

class Client extends EventEmitter {
  constructor() {
    super();
    this.connection = new EventEmitter();
    this.connection.stream = { encrypted: true, destroy() {} };
  }

  async connect() {
    this.connection.emit("authenticationSASL");
  }

  async query(text) {
    const [op, tag] = text.split(" ");
    if (op === "ECHO") return { rows: [{ tag, threadId }], rowCount: 1 };
    if (op === "HANG") {
      spam();
      return new Promise(() => {});
    }
    if (op === "UNCLONEABLE") return { rows: [{ f: () => 1 }], rowCount: 1 };
    if (op === "THROW_LATER" || op === "CRASH") {
      setTimeout(() => { throw new Error("driver boom"); }, 0);
      if (op === "CRASH") return new Promise(() => {});
      return { rows: [], rowCount: 0 };
    }
    if (op === "EXIT" || op === "EXIT_MIDCALL") {
      setTimeout(() => process.exit(0), 0);
      if (op === "EXIT_MIDCALL") return new Promise(() => {});
      return { rows: [], rowCount: 0 };
    }
    if (op === "SPAM") return { rows: [{ tag, ...(await spamUntilProgress()) }], rowCount: 1 };
    throw Object.assign(new Error(`fake-pg-wake does not understand: ${text}`), { code: "42601" });
  }

  async end() {}
}

module.exports = { Client };
