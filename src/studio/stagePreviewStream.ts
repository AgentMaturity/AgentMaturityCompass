import type { ServerResponse } from "node:http";
import type { TraceReviewCredential } from "../casebooks/traceReviewIdentity.js";
import { promptStageOperator } from "../prompt/promptStages.js";
import { previewPromptStage } from "../prompt/promptStagePreview.js";

const running = new Set<string>();
function configuredRoute() {
  const model = process.env.AMC_PROMPT_PREVIEW_LOCAL_MODEL;
  const port = Number(process.env.AMC_PROMPT_PREVIEW_LOCAL_PORT ?? "11434");
  return model && Number.isInteger(port) && port > 0 && port < 65536
    ? { model, port }
    : null;
}
export function localPreviewModel() {
  return configuredRoute()?.model ?? null;
}

export async function streamStagePreview(
  res: ServerResponse,
  workspace: string,
  credential: TraceReviewCredential,
  agent: string,
  stage: string,
  input: { event: string; prompt: string; maxTokens: number }
) {
  if (res.destroyed) return true as const;
  const route = configuredRoute();
  const refuse = (status: number, message: string) => {
    res.statusCode = status;
    res.end(JSON.stringify({ error: message }));
    return true as const;
  };
  if (!route)
    return refuse(403, "The workspace has no enabled local preview model.");
  if (running.has(workspace))
    return refuse(
      429,
      "A local preview is already running for this workspace."
    );
  running.add(workspace);
  const abort = new AbortController(),
    stop = () => abort.abort();
  res.once("close", stop);
  try {
    const report = await previewPromptStage(
      workspace,
      credential,
      agent,
      stage,
      { ...input, ...route, timeoutMs: 30000 },
      abort.signal,
      (frame) => {
        if (!res.headersSent)
          res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        if (res.destroyed || !res.write(JSON.stringify(frame) + "\n")) stop();
      }
    );
    if (!res.destroyed) {
      promptStageOperator(workspace, credential);
      res.end(JSON.stringify({ kind: "result", ...report }) + "\n");
    }
  } catch {
    if (!res.destroyed && !res.headersSent)
      return refuse(
        409,
        "The reviewed event, operator session or local route is unavailable."
      );
    if (!res.destroyed)
      res.end(
        JSON.stringify({ kind: "error", error: "The local preview stopped." }) +
          "\n"
      );
  } finally {
    res.removeListener("close", stop);
    running.delete(workspace);
  }
  return true as const;
}
