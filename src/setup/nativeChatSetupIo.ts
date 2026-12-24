/** The terminal side of chat's setup questions (nativeChatSetup.ts): inquirer prompts and the `amc credentials set` store. */
import inquirer from "inquirer";
import { openStore, readSecretFromStdinOrPrompt } from "../cli-credentials-commands.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { pricedOlderWay } from "../budgets/answerRoom.js";
import { newChatWay } from "../llm/providers/openaiLevels.js";
import { refusedChatRoutes } from "../studio/chatNext.js";
import { keepNamedKey } from "../llm/companyKeys.js";
import { inspectNativeFirstUse } from "./nativeFirstUseGuide.js";
import { workspaceModelFamilies, type ChatSetupDeps } from "./nativeChatSetup.js";

/** Ctrl-C at an inquirer question rejects; chat treats it as a cancelled question. */
async function orNull<T>(question: () => Promise<T>): Promise<T | null> {
  try { return await question(); } catch { return null; }
}

export function chatSetupDeps(io: { log: (line: string) => void }): ChatSetupDeps {
  return {
    env: process.env,
    log: io.log,
    ask: (message) => orNull(async () => (await inquirer.prompt<{ answer: string }>([{ type: "input", name: "answer", message }])).answer),
    askSecret: (ref) => orNull(() => readSecretFromStdinOrPrompt(credentialRef(ref))),
    inspect: inspectNativeFirstUse,
    storeCredential: async ({ ref, value, options }) => {
      const store = openStore({ projectDir: options.workspace, home: options.credentialsHome, file: options.credentialsFile });
      try {
        const tested = await keepNamedKey(store, options.workspace, credentialRef(ref), value);
        if (tested !== null) io.log(tested.reason);
        return store.paths.file;
      } finally {
        await store.close();
      }
    },
    modelFamilies: workspaceModelFamilies,
    openaiWay: async ({ workspace, agentId }, model) => newChatWay(model, {
      refused: refusedChatRoutes(workspace, ["openai-responses"]).size > 0, priced: pricedOlderWay(workspace, agentId ?? "default").includes(model)
    })
  };
}
