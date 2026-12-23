import { realpathSync } from "node:fs";
import { openLedger } from "../ledger/ledger.js";
import type { OrgSseHub } from "../org/orgSse.js";
import { execFile, type ChildProcess } from "node:child_process";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { lastChainCheck, recordCount, rememberCheck } from "../evidence/chainCheck.js";
import { bridgedCliChildEnv } from "../utils/providerKeys.js";

const running = new Set<string>();
const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const result = z.object({
  ok: z.boolean(), errors: z.array(z.string()), status: z.string().optional(), onlyMoved: z.boolean().optional(),
  chain: z.object({ ok: z.boolean(), errors: z.array(z.string()) }).strict(),
  trustRoot: z.object({ anchored: z.boolean(), monitorAdmission: z.object({ status: z.string() }).strip().optional() }).strip(),
  payloadsNotEvaluated: z.array(z.string()).optional()
}).strip();

/** A single low-priority child checks the signed store. Its exit code alone cannot distinguish an unpinned key. */
export function scheduleRecordCheck(folder: string): () => void {
  const workspace = realpathSync(folder);
  let child: ChildProcess | undefined;
  let stopped = false;
  const timer = setTimeout(() => {
    const previous = lastChainCheck(workspace);
    if (running.has(workspace) || (previous && Date.now() - previous.checkedAt < 86_400_000)) return;
    let words: string | undefined;
    const incomplete = () => rememberCheck(workspace, { records: 0, ok: null, texts: "not-read", words });
    try {
      const records = recordCount(workspace);
      running.add(workspace);
      child = execFile(process.execPath, [cli, "verify", "--json"], {
        cwd: workspace, timeout: 300_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
        env: { ...bridgedCliChildEnv(process.env), AMC_NON_INTERACTIVE: "1", NO_COLOR: "1", FORCE_COLOR: "0" }
      }, (error, stdout) => {
        running.delete(workspace);
        child = undefined;
        if (stopped || lastChainCheck(workspace) !== previous) return;
        try {
          if (error && (error.killed || ![1, 2, 3].includes(Number(error.code)))) return incomplete();
          const checked = result.parse(JSON.parse(stdout));
          const admission = checked.trustRoot.monitorAdmission?.status;
          const refused = admission && !["not-pinned", "admitted"].includes(admission);
          const partial = checked.onlyMoved || checked.payloadsNotEvaluated?.length ||
            (checked.status && ["verified-with-quarantine", "head-anchor-identity-changed", "head-anchor-reanchor-needed",
              "seal-check-unavailable", "head-anchor-unavailable"].includes(checked.status));
          const ok = refused ? false : partial ? null : checked.ok && checked.chain.ok;
          rememberCheck(workspace, { records, ok, keyPinned: checked.trustRoot.anchored,
            texts: checked.chain.ok && !partial ? "verified" : "not-read", firstError: checked.chain.errors[0] ?? checked.errors[0],
            ...(checked.onlyMoved ? { words: "The workspace moved. Run amc verify in its new folder." } : {}) });
        } catch { incomplete(); }
      });
      if (child.pid) {
        try { setPriority(child.pid, constants.priority.PRIORITY_LOW); }
        catch {
          words = "AMC could not start the check at low priority. Run amc verify in the workspace folder.";
          child.kill("SIGKILL");
        }
      }
    } catch {
      running.delete(workspace);
      incomplete();
    }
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
