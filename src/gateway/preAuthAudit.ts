import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Bounded audit rows for unauthenticated gateway refusals (LIVE-RUNTIME-21, D-R13): a client outside the allow list, a
 * request with no valid lease, and the carrier audits of a request no lease vouches for (SR-3). Each used to append a
 * signed row with no limit, so anyone who reached the port could grow the ledger and pollute audit counts.
 *
 * Per client address and audit type, at most `perMinute` such rows per minute (SR-9: one budget per type, so a flood of
 * one type never silences another). Past that the refusal is still answered and counted, and the counts are written as
 * one summary row per audit type (`suppressed: n`) when that client's minute is over, whether or not it asks again, or
 * when the server closes. Every other audit type is never limited, the kill-switch refusal among them: it comes only
 * after a lease verified, and a verified request's rows are always written.
 */
const WINDOW_MS = 60_000;
const MAX_CLIENTS = 10_000;
const OVERFLOW = "*"; // refusals from clients past MAX_CLIENTS share one window, so the map stays bounded
const LIMITED = new Map<string, PreAuthAuditSummary["severity"]>([["NETWORK_EGRESS_BLOCKED", "HIGH"], ["LEASE_INVALID_OR_MISSING", "HIGH"],
  ["AGENT_PROVIDED_KEY_IGNORED", "MED"], ["LEASE_QUERY_CARRIER_USED", "LOW"], ["LEASE_REFUSED", "MED"],
  ["PAIR_REDEEM_FAILED", "MED"], ["PAIR_REDEEM_RATE_LIMITED", "MED"], ["PAIR_EXPIRED", "MED"]]);

export interface PreAuthAuditSummary {
  auditType: string;
  severity: "HIGH" | "MED" | "LOW"; // the severity of the rows it stands for
  clientIp: string;
  suppressed: number;
  windowStartTs: number;
}

export interface PreAuthAuditLimiter {
  /** True when this refusal gets its own audit row. */
  shouldAudit(clientIp: string, auditType: string): boolean;
  /** Write every pending summary (the gateway calls this before it seals its session). The rows of a minute that goes on stay spent. */
  flushAll(): void;
}

interface Window {
  start: number;
  audited: Map<string, number>; // per audit type (SR-9)
  suppressed: Map<string, number>;
}

export function createPreAuthAuditLimiter(options: {
  appendSummary: (row: PreAuthAuditSummary) => void;
  perMinute?: number;
  now?: () => number;
}): PreAuthAuditLimiter {
  const { appendSummary, perMinute = 10, now = () => Date.now() } = options;
  const windows = new Map<string, Window>();
  const flush = (clientIp: string, window: Window): void => {
    const counts = [...window.suppressed];
    window.suppressed.clear();
    for (const [auditType, suppressed] of counts) {
      try {
        appendSummary({ auditType, severity: LIMITED.get(auditType) ?? "HIGH", clientIp, suppressed, windowStartTs: window.start });
      } catch (error) {
        console.error(`${suppressed} more refused requests (${auditType}) could not be recorded:`, error);
      }
    }
  };
  /** A burst can stop for good, so its count does not wait for another refusal. The timer never keeps the process running. */
  const countWhenOver = (clientIp: string, window: Window, at: number): void => {
    setTimeout(() => {
      if (windows.get(clientIp) !== window) return; // the next minute began, and that wrote it
      windows.delete(clientIp);
      flush(clientIp, window);
    }, window.start + WINDOW_MS - at).unref();
  };
  const live = (clientIp: string, at: number): Window | undefined => {
    const window = windows.get(clientIp);
    if (window && at - window.start >= WINDOW_MS) {
      windows.delete(clientIp);
      flush(clientIp, window);
      return undefined;
    }
    return window;
  };
  return {
    shouldAudit(clientIp, auditType) {
      if (!LIMITED.has(auditType)) return true;
      const at = now();
      let key = clientIp;
      let window = live(key, at);
      if (!window && windows.size >= MAX_CLIENTS) {
        for (const ip of [...windows.keys()]) live(ip, at);
        if (windows.size >= MAX_CLIENTS) {
          key = OVERFLOW;
          window = live(key, at);
        }
      }
      if (!window) {
        window = { start: at, audited: new Map(), suppressed: new Map() };
        windows.set(key, window);
      }
      const audited = window.audited.get(auditType) ?? 0;
      if (audited < perMinute) {
        window.audited.set(auditType, audited + 1);
        return true;
      }
      if (window.suppressed.size === 0) countWhenOver(key, window, at);
      window.suppressed.set(auditType, (window.suppressed.get(auditType) ?? 0) + 1);
      return false;
    },
    flushAll() {
      for (const [clientIp, window] of windows) flush(clientIp, window);
    }
  };
}

const workspaceLimiters: PreAuthAuditLimiter[] = [];

/**
 * One limiter for all servers of this process. `who` names the workspace whose ledger takes the rows, then the caller; the count of the rest
 * goes to the same ledger. The answer says whether this refusal gets its own row.
 */
export function createWorkspaceAuditLimiter<Who extends readonly [workspace: string, ...caller: string[]]>(
  label: string,
  appendCount: (who: Who, count: PreAuthAuditSummary) => void
): (who: Who, auditType: string) => boolean {
  const limiter = createPreAuthAuditLimiter({
    appendSummary: (count) => {
      const who = count.clientIp === OVERFLOW ? null : JSON.parse(count.clientIp) as Who;
      // The shared window names no workspace, and a workspace that was moved away gets no new ledger.
      if (who !== null && existsSync(join(who[0], ".amc", "evidence.sqlite"))) appendCount(who, count);
      else console.error(`${label}: ${count.suppressed} more refused requests were not recorded one by one`);
    }
  });
  workspaceLimiters.push(limiter);
  return (who, auditType) => limiter.shouldAudit(JSON.stringify(who), auditType);
}

/** Every server that refuses callers calls this when it closes, so the count of a burst that just stopped is written before the process ends. */
export function writeOpenAuditCounts(): void {
  for (const limiter of workspaceLimiters) limiter.flushAll();
}
