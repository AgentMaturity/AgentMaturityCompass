import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { buildPromptPackForApi, promptPolicyApplyForApi } from "../src/prompt/promptPackApi.js";
import type { PromptProviderFiles } from "../src/prompt/promptPackSchema.js";
import { verifyPromptPackFile } from "../src/prompt/promptPackVerifier.js";
import { loadPromptPolicy, promptLatestPackPath } from "../src/prompt/promptPolicyStore.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

/**
 * S-10: the prompt asked for evidence references in every answer, so a model put invented ones into a made-up example.
 * Version 2 of the templates makes the exception. The text of version 1 stays as it is, because a signed policy that
 * names it, and every approval bound to a pack built from it, rest on those words.
 */
const VERSION_1 = [
  "- schemaId: amc.output.v1",
  "- Return UNKNOWN when evidence is missing.",
  "- Strong claims must include evidenceRefs.",
  "- Cite evidenceRefs as a ledger event id or event hash (evh:<hash> is accepted); run ids are not evidence references."
];
const EXCEPTION = "- When the request says that an example is made up, no evidence exists for it: leave evidenceRefs out of that example and do not invent one.";

let workspace: string;
const texts = (files: PromptProviderFiles) => [files.openai.systemMessage, files.anthropic.system, files.gemini.systemInstruction, files.xai.systemMessage,
  files.openrouter.systemMessage, files.generic.systemMessage];
const contract = (text: string) => text.slice(text.indexOf("Output contract:\n") + "Output contract:\n".length, text.indexOf("\nContinuous recurrence")).split("\n");
const verifies = (file: string) => verifyPromptPackFile({ file, trust: workspaceKeyTrust(workspace) });

beforeAll(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-prompt-templates");
  workspace = mkdtempSync(join(tmpdir(), "amc-prompt-templates-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

test("a new workspace asks for evidence in every provider's prompt, but not for a made-up example", () => {
  const built = buildPromptPackForApi({ workspace, agentId: "default" });
  for (const text of texts(built.providerFiles)) {
    expect(text).toMatch(/^AMC Northstar Prompt \([a-z]+_northstar_v2\)\n/);
    expect(contract(text)).toEqual([...VERSION_1, EXCEPTION]);
  }
  expect(verifies(promptLatestPackPath(workspace, "default")).ok).toBe(true);
});

test("a workspace whose signed policy names version 1 keeps that text to the letter until its owner names version 2, and the old pack still verifies", () => {
  const current = loadPromptPolicy(workspace), kept = join(workspace, "version-1.amcprompt");
  const policy = JSON.parse(JSON.stringify(current).replaceAll("_northstar_v2", "_northstar_v1")) as typeof current;
  promptPolicyApplyForApi({ workspace, policy, reason: "a policy of an earlier build", actor: "test-owner" });
  const old = buildPromptPackForApi({ workspace, agentId: "default" });
  for (const text of texts(old.providerFiles)) expect(contract(text)).toEqual(VERSION_1);
  writeFileSync(kept, readFileSync(promptLatestPackPath(workspace, "default")));

  promptPolicyApplyForApi({ workspace, policy: current, reason: "take the new wording", actor: "test-owner" });
  const now = buildPromptPackForApi({ workspace, agentId: "default" });
  // Nothing else in the prompt differs between the two versions.
  expect(texts(now.providerFiles).map(text => text.replace("_northstar_v2", "_northstar_v1").replace(`${EXCEPTION}\n`, ""))).toEqual(texts(old.providerFiles));
  expect(verifies(kept)).toMatchObject({ ok: true, templateId: expect.stringMatching(/_northstar_v1$/) });
});
