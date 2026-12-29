import { expect, test } from "vitest";
import { addressesOf, noteAddress } from "../src/setup/starterAddresses.js";
import { nobodyListens, unknownAiWords } from "../src/llm/programAway.js";
import { httpFailureCode, LLM_FAILURE_CODE } from "../src/llm/llmFailure.js";
import { recordLines } from "../src/cli/ask/askAnswer.js";
import { PERSON, SOMEBODY } from "./settings/home.js";

import { at, ownFolder, terminalChat } from "./helpers/keptChats.js";
import { aiAsTyped, assertWayOut, earlierRecord, findAi } from "../src/cli/ask/askAi.js";
import { inspectNativeFirstUse } from "../src/setup/nativeFirstUseGuide.js";
import { AskRefusal } from "../src/cli/ask/askWords.js";

ownFolder();

test("the next folder offers only this person's recent local addresses, newest first", () => {
  const local = (index: number) => ({ provider: "ollama", model: "small", baseUrl: "http://127.0.0.1:" + (53000 + index) });
  expect(noteAddress(at.folder, null, local(0))).toBe(false);
  expect(noteAddress(at.folder, PERSON, { ...local(0), baseUrl: "https://example.org" })).toBe(false);
  for (const index of [1, 2, 3, 4, 5, 6, 3]) expect(noteAddress(at.folder, PERSON, local(index))).toBe(true);
  expect(addressesOf(PERSON).map(row => row.baseUrl)).toEqual([3, 6, 5, 4, 2].map(index => local(index).baseUrl));
  expect(addressesOf(SOMEBODY)).toEqual([]);
  expect(addressesOf(null)).toEqual([]);
});

test("local connection failures and missing models have distinct guidance", () => {
  expect(nobodyListens("http://[::1]:53000", "ECONNREFUSED")).toBe(true);
  expect(nobodyListens("https://example.org", "ECONNREFUSED")).toBe(false);
  expect(nobodyListens("http://127.0.0.1", "ETIMEDOUT")).toBe(false);
  expect(httpFailureCode(400, '{"error":{"code":"model_not_found"}}')).toBe(LLM_FAILURE_CODE.MODEL_UNAVAILABLE);
  expect(httpFailureCode(400, '{}')).toBe(LLM_FAILURE_CODE.INVALID_REQUEST);
  expect(unknownAiWords({ asked: { provider: "ollama", model: "small\u001b" } })).toContain("small\\u001b");
});

test("the terminal record line shows controls in model names as text", () => {
  expect(recordLines({ provider: "ollama", model: "small\u001b[1m\u009b" }, "12345678")).toContain("small\\u001b[1m\\u009b");
});

test("ask selects the newest record of the named agent or one matching prefix", () => {
  expect(() => earlierRecord(at.folder, "default", undefined)).toThrow(AskRefusal);
  const id = terminalChat(["first"]);
  terminalChat(["elsewhere"], { agentId: "second" });
  expect(earlierRecord(at.folder, "default", undefined)).toEqual({ id, ai: null });
  expect(earlierRecord(at.folder, "default", id.slice(0, 8)).id).toBe(id);
  expect(() => earlierRecord(at.folder, "default", id.slice(0, 2))).toThrow(AskRefusal);
});

test("ask distinguishes a sample, a local AI and a missing choice before starting a run", async () => {
  const choice = { workspace: at.folder, agentId: "default" };
  const deps = { env: {}, log: () => {}, ask: async () => null, askSecret: async () => null,
    inspect: inspectNativeFirstUse, storeCredential: async () => { throw new Error("No secret supplied"); }, modelFamilies: () => [] };
  const sample = await findAi({ ...choice, provider: "stub" }, deps);
  expect(aiAsTyped(sample)).toBe("stub");
  expect(() => assertWayOut(at.folder, sample)).not.toThrow();
  const local = await findAi({ ...choice, provider: "ollama", model: "mini" }, deps);
  expect(aiAsTyped(local)).toBe("ollama/mini");
  await expect(findAi(choice, deps)).rejects.toThrow(AskRefusal);
  await expect(findAi({ ...choice, provider: "unknown-company", model: "mini" }, deps)).rejects.toThrow(AskRefusal);
  await expect(findAi({ ...choice, provider: "ollama" }, deps)).rejects.toThrow(AskRefusal);
});
