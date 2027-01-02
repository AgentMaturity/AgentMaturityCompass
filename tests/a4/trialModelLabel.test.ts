import { expect, test } from "vitest";
import { acpRouteFor } from "../../src/acp/acpStdioMain.js";
import { okStream } from "../helpers/llmStubUpstream.js";

test("a reviewed local draft requires the approved model label on the actual response", async () => {
  const selected = acpRouteFor({ workspace: ".", agentId: "default", providerId: "llamacpp", model: "expected",
    systemPrompt: "Draft one notice.", trialReview: "c".repeat(64), steeringTaskId: "a".repeat(64), tools: "none",
    initiator: "LOCAL_USER:test", maxSteps: 1, maxTokens: 1024, maxRetries: "0", credentialsMode: "operator-only" });
  if ("error" in selected) throw new Error(selected.error);
  const decode = async (first?: string, final?: string) => {
    const stream = okStream([
      { data: JSON.stringify({ model: first, choices: [{ index: 0, delta: { role: "assistant", content: "Notice." } }] }) },
      { data: JSON.stringify({ model: final, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) },
      { data: JSON.stringify({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 } }) },
      { data: "[DONE]" }
    ]);
    const chunks = [];
    for await (const chunk of selected.adapter.decode(stream)) chunks.push(chunk);
    return chunks;
  };
  expect((await decode("expected")).length).toBeGreaterThan(0);
  await expect(decode()).rejects.toThrow(/model ID/);
  await expect(decode("actual")).rejects.toThrow(/model ID/);
  await expect(decode("expected","actual")).rejects.toThrow(/model ID/);
}, 30_000);
