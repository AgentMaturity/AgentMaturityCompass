import { realpathSync } from "node:fs";
import { openLedger } from "../ledger/ledger.js";
import type { OrgSseHub } from "../org/orgSse.js";
import { execFile, type ChildProcess } from "node:child_process";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { lastChainCheck, lastCheckWasWhole, recordCount, rememberCheck, storeAnswer } from "../evidence/chainCheck.js";
import { bridgedCliChildEnv } from "../utils/providerKeys.js";

const running = new Map<string, Promise<void>>();
const cli = fileURLToPath(new URL("../../dist/amc.js", import.meta.url));
const result = z.object({
  errors: z.array(z.string()), status: z.string().optional(), onlyMoved: z.boolean().optional(),
  chain: z.object({ ok: z.boolean(), errors: z.array(z.string()) }).strict(),
  trustRoot: z.object({ anchored: z.boolean(), monitorAdmission: z.object({ status: z.string() }).strip().optional() }).strip(),
  payloadsNotEvaluated: z.array(z.string()).optional(), quarantinedSessions: z.array(z.string()).optional(),
  headAnchor: z.object({ status: z.string(), position: z.number().int().nullable().optional(), newer: z.number().int().optional() }).strip().optional()
}).strip();

/** What the answer of `amc verify --json` says about the whole store. The child cannot open the vault: locked texts stay unread. */
export function readAnswer(stdout: string): ReturnType<typeof storeAnswer> {
  const checked = result.parse(JSON.parse(stdout));
  return storeAnswer({ ...checked, failed: checked.errors.length > 0 || !checked.chain.ok, firstError: checked.chain.errors[0] ?? checked.errors[0] });
}

/** A single low-priority child checks the signed store. Its exit code alone cannot distinguish an unpinned key. Who asks while it runs waits for the same answer. */
function check(workspace: string, stopped: () => boolean, begun: (child: ChildProcess) => void): Promise<void> {
  const now = running.get(workspace);
  if (now !== undefined) return now;
  const previous = lastChainCheck(workspace);
  let words: string | undefined;
  let records = 0;
  const incomplete = () => rememberCheck(workspace, { whole: false, records, ok: null, texts: "not-read", words });
  const work = new Promise<void>((done) => {
    try {
      records = recordCount(workspace);
      const child = execFile(process.execPath, [cli, "verify", "--json"], {
        cwd: workspace, timeout: 300_000, killSignal: "SIGKILL", encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024, // The answer has a line for each locked text.
        env: { ...bridgedCliChildEnv(process.env), AMC_NON_INTERACTIVE: "1", NO_COLOR: "1", FORCE_COLOR: "0" }
      }, (error, stdout) => {
        done();
        // A newer whole check, or a failure found meanwhile, stays.
        const latest = lastChainCheck(workspace);
        if (stopped() || (latest !== previous && (lastCheckWasWhole(workspace) || latest?.ok === false))) return;
        try {
          if (error && (error.killed || ![1, 2, 3].includes(Number(error.code)))) return incomplete();
          rememberCheck(workspace, { records, ...readAnswer(stdout) });
        } catch { incomplete(); }
      });
      begun(child);
      if (child.pid) {
        try { setPriority(child.pid, constants.priority.PRIORITY_LOW); }
        catch {
          words = "AMC could not start the check at low priority. Run amc verify in the workspace folder.";
          child.kill("SIGKILL");
        }
      }
    } catch {
      incomplete();
      done();
    }
  }).finally(() => running.delete(workspace));
  running.set(workspace, work);
  return work;
}

/** A person asks for a whole check now. It changes no record. A failure goes on the list of problems, as after `amc verify` (checkIncidents.ts). */
export const checkRecordsNow = (folder: string): Promise<void> => check(realpathSync(folder), () => false, () => {});

export function scheduleRecordCheck(folder: string): () => void {
  const workspace = realpathSync(folder);
  let child: ChildProcess | undefined;
  let stopped = false;
  const timer = setTimeout(() => {
    const previous = lastChainCheck(workspace);
    if (previous && lastCheckWasWhole(workspace) && Date.now() - previous.checkedAt < 86_400_000) return;
    void check(workspace, () => stopped, (begun) => { child = begun; });
  }, 60_000);
  timer.unref();
  return () => { stopped = true; clearTimeout(timer); child?.kill("SIGKILL"); };
}

/** Writers include separate CLI processes. Check only the tail while a page is listening. */
export function watchRecords(workspace: string, hub: OrgSseHub): () => void {
  let previous: string | undefined;
  let last = -Infinity;
  const tick = () => {
    if ((!hub.size() && previous !== undefined) || performance.now() - last < 1000) return;
    try {
      const ledger = openLedger(workspace, { readonly: true });
      let head: string;
      try {
        ledger.db.pragma("busy_timeout = 0");
        head = ledger.db.prepare("SELECT id FROM evidence_events ORDER BY rowid DESC LIMIT 1").pluck().get() as string ?? "";
      } finally { ledger.close(); }
      if (head && previous !== undefined && previous !== head) {
        hub.emit({ type: "EVIDENCE_RECORD_ADDED", nodeIds: [], version: 1, ts: Date.now() });
        last = performance.now();
      }
      previous = head;
    } catch { /* A busy store can be retried on the next tick. */ }
  };
  tick();
  const timer = setInterval(tick, 1000);
  timer.unref();
  return () => clearInterval(timer);
}
