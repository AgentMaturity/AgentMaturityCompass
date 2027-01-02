import { z } from "zod";
import { describeRecord, recordWindow } from "../evidence/recordDetail.js";
import { checkRecord } from "../evidence/recordCheck.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { apiError, apiRequestError, apiSuccess } from "./apiHelpers.js";
import { openLedger } from "../ledger/ledger.js";
import { BadCursor, listRecords, recordQuery, RecordReader } from "../evidence/recordList.js";

export function handleRecordRead(path: string, req: IncomingMessage, res: ServerResponse, workspace: string, roles: ReadonlySet<string>): boolean {
  res.setHeader("Cache-Control", "no-store");
  const params = new URL(req.url ?? "", "http://localhost").searchParams;
  const query = recordQuery.safeParse(Object.fromEntries(params));
  if (!query.success || new Set(params.keys()).size !== params.size) {
    apiError(res, 400, "Choose a valid time range and record kind. Use 1 to 200 records and up to 200 search characters.");
    return true;
  }
  let ledger: ReturnType<typeof openLedger> | undefined;
  try {
    ledger = openLedger(workspace, { readonly: true });
    ledger.db.pragma("busy_timeout = 100");
    const reader = new RecordReader(ledger, roles);
    if (path === "/api/v1/evidence/records") {
      apiSuccess(res, ledger.db.transaction(() => listRecords(reader, query.data))());
    } else {
      const match = /^\/api\/v1\/evidence\/records\/([^/]+)(\/check)?$/.exec(path);
      if (!match) return false;
      let id = "";
      try { id = decodeURIComponent(match[1]!); } catch { /* invalid encoding */ }
      if (params.size || !z.string().min(1).max(200).regex(/^[^/\x00]+$/).safeParse(id).success) {
        apiError(res, 400, "Use a record id of up to 200 characters without a slash."); return true;
      }
      const result = ledger.db.transaction(() => {
        const window = recordWindow(reader, id);
        return window && (match[2] ? checkRecord(reader, window) : describeRecord(reader, window));
      })();
      if (result) apiSuccess(res, result);
      else apiError(res, 404, "no such record in this workspace");
    }
  } catch (error) {
    if (error instanceof BadCursor) apiError(res, 400, "This page does not match the search. Start again from the newest records.");
    else {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || !code.startsWith("SQLITE_")) throw error;
      apiRequestError(res, error, /^SQLITE_(BUSY|LOCKED)/.test(code) ? "Another program is using the records. Try again in a moment."
        : "AMC cannot read the records. Run amc verify in the workspace folder.", 503);
    }
  } finally { ledger?.close(); }
  return true;
}

export async function handleActionRead(path: string, req: IncomingMessage, res: ServerResponse, workspace: string): Promise<boolean> {
  res.setHeader("Cache-Control", "no-store");
  const { SESSION_ID, sessionActions } = await import("../evidence/sessionAudit.js");
  const params = new URL(req.url ?? "", "http://localhost").searchParams;
  const query = z.object({ agentId: z.string().min(1).max(200).default("default") }).strict().safeParse(Object.fromEntries(params));
  const id = path.split("/").at(-2) ?? "";
  if (!SESSION_ID.test(id) || !query.success || params.size > 1) {
    apiError(res, 400, "Use a valid chat and agent id."); return true;
  }
  try {
    const actions = sessionActions(workspace, query.data.agentId, id);
    if (!actions) apiError(res, 404, "AMC could not find this chat for this agent.");
    else apiSuccess(res, { actions });
  } catch (error) {
    const { SessionHistoryRefused } = await import("../session/sessionEventHistory.js");
    if (!(error instanceof SessionHistoryRefused)) throw error;
    apiError(res, 409, "AMC could not check this chat. Run amc verify in the workspace folder.");
  }
  return true;
}
