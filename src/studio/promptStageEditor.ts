import { traceHead, traceBody, traceEnd } from "./traceShell.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { localPreviewModel, streamStagePreview } from "./stagePreviewStream.js";
import { stageAction as actions, stageName as name, stageDigest as sha } from "./tracePromptInputs.js";
import { BrowserReviewSession } from "../casebooks/traceReviewIdentity.js";
import { readBoundedBody } from "../gateway/requestBody.js";
import { editStageSnapshot, listStageSnapshots, readStageSnapshot, stageSnapshotPath } from "../prompt/promptStageEdits.js";
import { applyPromptStage, preparePromptStage, promptStageHistory } from "../prompt/promptStages.js";
import { vaultStatus } from "../vault/vault.js";
import { NativeAdmissionError } from "./nativeAdmission.js";
import { TraceAccessDenied } from "../watch/projectTraceGrants.js";

export class StageVaultLocked extends Error {}
export const STAGE_EDITOR = "/prompt-stages";

const esc = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export async function serveStageEditor(req: IncomingMessage, res: ServerResponse, workspace: string,
  scope: { agent: string; project: string; stage: string }, csrf: string, check: () => void, readOnly: () => boolean) {
  name.parse(scope.agent); name.parse(scope.stage);
  let write = false;
  const session = new BrowserReviewSession(req, () => {
    check();
    if (write && readOnly()) throw new TraceAccessDenied();
    if (write && !vaultStatus(workspace).unlocked) throw new StageVaultLocked();
  });
  const reply = (status: number, body: unknown) => {
    res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); return true as const;
  };
  if (req.method === "GET") {
    const history = promptStageHistory(workspace, session, scope.agent, scope.stage).reverse();
    const head = history[0]?.event ?? "";
    const sources = listStageSnapshots(workspace, session, scope.agent).slice(-100).reverse();
    const choices = [
      ...history.slice(0, 30).map(e => '<option value="event:' + e.event + '">' + (e.event === head ? "Current stage " : "Stage event ") + e.event.slice(0,12) + '</option>'),
      ...sources.map(n => '<option value="' + esc(n) + '">' + esc(n) + '</option>'),
    ].join("");
    const locked = readOnly(), previewModel = localPreviewModel();
    const body = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Managed prompt stages · AMC</title>'
      + traceHead + '<script defer src="console/assets/promptStageEditor.js"></script>' + traceBody
      + '<header class="lede"><h1>Managed prompt stages</h1><p class="sub">Stage changes apply to agent ' + esc(scope.agent) + ' across this workspace.</p></header>'
      + '<form class="card glass" method="get"><input type="hidden" name="agent" value="' + esc(scope.agent) + '"><input type="hidden" name="project" value="' + esc(scope.project)
      + '"><label>Stage name <input required name="stage" maxlength="120" value="' + esc(scope.stage) + '"></label><button class="btn">Open stage</button></form>'
      + '<p>Current stage event <code id="stage-head">' + (head || "empty") + '</code></p>'
      + (locked ? '<p>This workspace is read-only. You can inspect revisions and preview stage changes.</p>' : '')
      + '<form class="card glass" id="stage-editor" data-readonly="' + String(locked) + '" data-csrf="' + esc(csrf) + '" data-head="' + head + '">'
      + '<label>Managed snapshot or stage event <input name="snapshot" list="stage-sources" maxlength="96" autocomplete="off" value="' + esc(head ? "event:" + head : sources[0] ?? "") + '"></label>'
      + '<datalist id="stage-sources">' + choices + '</datalist><button class="btn" value="open">Open revision</button>'
      + '<p>Choose a built snapshot or a stage event. A saved revision keeps the workspace instructions and replaces its operator instructions.</p>'
      + '<details class="group"><summary>Verified system message</summary><pre class="paper" id="system-message"></pre></details>'
      + '<label>Operator instructions<textarea name="instructions" rows="5" maxlength="16384"></textarea></label>'
      + '<button class="btn" value="save" disabled>Save signed revision</button>'
      + '<p>Preview a managed snapshot to promote it, or a prior event to roll back. An independent reviewer must approve this exact transition.</p>'
      + '<button class="btn go" value="prepare">Preview stage change</button> <button class="btn" value="apply" disabled>Apply approved change</button>'
      + '</form>'
      + (head && !locked && previewModel ? '<details class="group"><summary>Preview the current stage locally</summary><form id="stage-stream"><p>Local model <strong>'
        + esc(previewModel) + '</strong>. The native session records the test prompt and model response.</p><label>Test prompt <textarea name="prompt" required maxlength="4096"></textarea></label>'
        + '<label>Maximum output tokens <input name="tokens" type="number" required min="1" max="512" value="64"></label><button class="btn">Start local preview</button> '
        + '<button class="btn" type="button" id="stop-preview" disabled>Stop preview</button></form><pre class="paper" id="live-output" aria-label="Provisional model text"></pre></details>' : '')
      + '<p id="stage-status" role="status" tabindex="-1"></p><pre class="paper" id="preview" aria-label="Stage change details"></pre>' + traceEnd;
    check();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    res.end(body); return true as const;
  }
  if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") return reply(415, { error: "JSON is required." });
  const raw = await readBoundedBody(req, 128 * 1024);
  if (raw === null) {
    res.setHeader("Connection", "close"); res.once("finish", () => req.destroy()); return reply(413, {error:"Stage request exceeds its size limit."});
  }
  let value: unknown;
  try { value = JSON.parse(raw.toString("utf8")); } catch { return reply(400, {error:"Invalid JSON."}); }
  const parsed = actions.safeParse(value);
  if (!parsed.success) return reply(400, {error:"Invalid stage request."});
  const op = parsed.data;
  write = op.action === "save" || op.action === "apply" || op.action === "stream";
  session.current(workspace);
  if (op.action === "stream") return await streamStagePreview(res,workspace,session,scope.agent,scope.stage,
    {event:op.event,prompt:op.prompt,maxTokens:op.maxTokens});
  try {
    let result: unknown;
    if (op.action === "open") result = readStageSnapshot(workspace, session, scope.agent, scope.stage, op.snapshot);
    else if (op.action === "save") result = await editStageSnapshot(workspace, session, scope.agent, scope.stage, op);
    else {
      const target = op.target.startsWith("event:") ? { rollbackTo: sha.parse(op.target.slice(6)) }
        : { candidate: stageSnapshotPath(workspace, scope.agent, op.target) };
      const input = { agent: scope.agent, stage: scope.stage, expected: op.expected, ...target };
      result = op.action === "prepare" ? { ...preparePromptStage(workspace, session, input), ...target }
        : await applyPromptStage(workspace, session, input, op.subject);
    }
    session.current(workspace);
    return reply(200, result);
  } catch (error) {
    if (error instanceof TraceAccessDenied || error instanceof NativeAdmissionError || error instanceof StageVaultLocked) throw error;
    const message = error instanceof Error ? error.message : "";
    if (message.includes("changed")) return reply(409, {error:"The selected revision or stage changed. Reopen it and preview again."});
    if (message.includes("independent current approval")) return reply(403, {error:"An independent current approval of this exact stage transition is required."});
    return reply(422, {error:"The revision or transition could not be verified. Check the selected snapshot, signed policy, lint and stage history."});
  }
}
