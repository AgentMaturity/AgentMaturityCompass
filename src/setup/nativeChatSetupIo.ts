/** The terminal side of chat's setup questions (nativeChatSetup.ts): inquirer prompts and the `amc credentials set` store. */
import inquirer from "inquirer";
import { openStore, readSecretFromStdinOrPrompt } from "../cli-credentials-commands.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { keepNamedKey } from "../llm/companyKeys.js";
import { STUDIO_TRIAL_PROVIDERS } from "../llm/studioProviders.js";
import { chatStartOf } from "../studio/chatStart.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { inspectNativeFirstUse } from "./nativeFirstUseGuide.js";
import { workspaceModelFamilies, type ChatSetupDeps, type UsualAi } from "./nativeChatSetup.js";

/** Ctrl-C at an inquirer question rejects; chat treats it as a cancelled question. */
async function orNull<T>(question: () => Promise<T>): Promise<T | null> {
  try { return await question(); } catch { return null; }
}

/** The order that the person at this terminal keeps. A file or an account that AMC cannot check chooses nothing. */
export async function usualAis(workspace: string, agentId?: string): Promise<readonly UsualAi[]> {
  const saved = chatStartOf(terminalPerson(workspace))?.ais ?? [];
  if (saved.length === 0) return [];
  const { forNewChat, refusedChatRoutes } = await import("../studio/chatNext.js"), order = saved.map(forNewChat(workspace, agentId));
  const refused: ReadonlySet<string> = refusedChatRoutes(workspace, STUDIO_TRIAL_PROVIDERS.filter(id => order.some(({ provider }) => provider === id)));
  return order.map(({ provider, model }) => ({ provider, model, name: aiName(provider), refused: refused.has(provider) }));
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
    usual: usualAis,
    openaiWay: async ({ workspace, agentId }, model) => (await import("../studio/chatNext.js")).openaiWays(workspace, agentId)(model)
  };
}
