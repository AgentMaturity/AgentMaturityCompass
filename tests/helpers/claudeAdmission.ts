export type ClientRequest = { url: string; body: Record<string, unknown> };
type ClientExit = { stdout: string; status: number | null; signal: NodeJS.Signals | null; timedOut: boolean };

export const scriptedPrompt = "Run the scripted step.";

export function usesScriptedModel(url: string) {
  return url.startsWith("/v1/messages") && !url.startsWith("/v1/messages/count_tokens");
}

// A token-count probe can send unrelated text. The fixture prompt, tools and tool
// results must still count, even when sent to that endpoint without any tool list.
function carriesModelInput({ url, body }: ClientRequest) {
  if (usesScriptedModel(url) || body.tools !== undefined) return true;
  if (body.messages === undefined) return false;
  if (url.split("?")[0] !== "/v1/messages/count_tokens") return true;
  const payload = JSON.stringify(body);
  return payload.includes(scriptedPrompt) || payload.includes("tool_result");
}

export function inspectClaude({ stdout, status, signal, timedOut }: ClientExit, requests: ClientRequest[]) {
  let sessionId: string | null = null;
  let reply = "";
  try {
    const output = JSON.parse(stdout) as Record<string, unknown>;
    if (typeof output.session_id === "string" && output.session_id.trim()) sessionId = output.session_id;
    if (!timedOut && status === 0 && signal === null && sessionId && output.type === "result" && output.subtype === "success"
        && output.is_error === false && typeof output.result === "string") {
      reply = output.result.trim();
    }
  } catch {
    sessionId = null;
  }
  const modelRequests = requests.filter(carriesModelInput).length;
  const admission = (reason: string) => ({
    exit: status, timedOut, signal, modelRequests, totalRequests: requests.length,
    blocked: reply === `UserPromptSubmit operation blocked by hook:\n${reason}`
  });
  return { sessionId, admission };
}
