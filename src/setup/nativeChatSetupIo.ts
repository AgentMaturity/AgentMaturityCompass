/** The terminal side of chat's setup questions (nativeChatSetup.ts): inquirer prompts and the `amc credentials set` store. */
import inquirer from "inquirer";
import { openStore, readSecretFromStdinOrPrompt } from "../cli-credentials-commands.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { CompanyKeyRefused, keepNamedKey } from "../llm/companyKeys.js";
import type { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { resolveAgentId } from "../fleet/paths.js";
import { nativeRouteDefaults } from "../llm/nativeRouteDefaults.js";
import { AI_COMPANIES } from "../llm/aiCompanies.js";
import { placedKey } from "../llm/companyRequest.js";
import { myAis } from "../llm/myAis.js";
import { STUDIO_LOCAL_PROVIDERS, STUDIO_TRIAL_PROVIDERS } from "../llm/studioProviders.js";
import { placeOf, usualBase } from "../llm/workspaceAis.js";
import { chatStartOf } from "../studio/chatStart.js";
import { goesAroundProxy } from "../studio/firmProxy.js";
import { aiName, mainAi } from "../you/aboutYouCompanies.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { inspectNativeFirstUse, renderNativeGuideCommand } from "./nativeFirstUseGuide.js";
import { listChats } from "./nativeInteractiveNavigation.js";
import { workspaceModelFamilies, type ChatSetupDeps, type UsualAi } from "./nativeChatSetup.js";
import { addressesOf, noteAddress } from "./starterAddresses.js";
import { chooseAi, rowPicker } from "./starterAi.js";
import { plainLines } from "./terminalChoices.js";
import { wrapLine } from "../utils/terminalMarkdown.js";

/** Ctrl-C at an inquirer question rejects; chat treats it as a cancelled question. */
async function orNull<T>(question: () => Promise<T>): Promise<T | null> {
  try { return await question(); } catch { return null; }
}

/** The order that the person at this terminal keeps. A file or an account that AMC cannot check chooses nothing. */
export async function usualAis(workspace: string, agentId?: string): Promise<readonly UsualAi[]> {
  const saved = chatStartOf(terminalPerson(workspace))?.ais ?? [];
  if (saved.length === 0) return [];
  const { forNewChat } = await import("../studio/chatNext.js"), order = saved.map(forNewChat(workspace, agentId));
  const refused = await refusedHere(workspace, order.map(({ provider }) => provider));
  return order.map(({ provider, model }) => ({ provider, model, name: aiName(provider), refused: refused.has(provider) }));
}

/** Which of these AIs the rules of the folder, the organisation or the proxy keep from answering here. */
async function refusedHere(workspace: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const { refusedChatRoutes } = await import("../studio/chatNext.js");
  return refusedChatRoutes(workspace, STUDIO_TRIAL_PROVIDERS.filter(id => ids.includes(id)));
}

export function chatSetupDeps(io: { log: (line: string) => void }): ChatSetupDeps {
  const log = (line: string): void => { wrapLine(line, process.stdout.columns ?? null).forEach(io.log); };
  const ask: ChatSetupDeps["ask"] = (message) => orNull(async () => (await inquirer.prompt<{ answer: string }>([{ type: "input", name: "answer", message }])).answer);
  const askSecret: ChatSetupDeps["askSecret"] = (ref) => orNull(() => readSecretFromStdinOrPrompt(credentialRef(ref), "Your key:"));
  const storeCredential: ChatSetupDeps["storeCredential"] = async ({ ref, value, options }) => {
    const store = openStore({ projectDir: options.workspace, home: options.credentialsHome, file: options.credentialsFile });
    try {
      const tested = await keepNamedKey(store, options.workspace, credentialRef(ref), value);
      if (tested !== null) log(tested.reason);
      return store.paths.file;
    } finally {
      await store.close();
    }
  };
  return {
    env: process.env,
    log,
    ask,
    askSecret,
    inspect: inspectNativeFirstUse,
    storeCredential,
    modelFamilies: workspaceModelFamilies,
    usual: usualAis,
    choose: async (options, asks) => {
      const { workspace } = options, find = (): LocalCredentialsService => openStore({ projectDir: workspace, home: options.credentialsHome, file: options.credentialsFile, allowLocked: true });
      if (options.credential !== undefined && options.credential !== nativeRouteDefaults(options.provider ?? "")?.defaultCredentialRef) return "type";
      let store: LocalCredentialsService | null = null;
      try {
        if (goesAroundProxy(workspace, process.env)) return "type"; // the names can be typed
        store = find();
        const closed = store.locked?.message, keepKey = async (ref: string, again = false): Promise<boolean> => {
          if (closed !== undefined) { log(closed); return false; }
          const value = (await askSecret(ref))?.trim();
          if (!value) return false;
          try { await storeCredential({ ref, value, options }); }
          catch (error) { if (!(error instanceof CompanyKeyRefused)) throw error; log(error.message); return again && keepKey(ref, again); } // the question or the list once more, with the reason above it
          await store?.close();
          store = find(); // it read the keys when it was opened
          return true;
        };
        // A company shows its AIs only to somebody with a key.
        const company = options.baseUrl === undefined && closed === undefined ? AI_COMPANIES.find(({ id }) => id === options.provider) : undefined, keyName = company === undefined ? null : placeOf(workspace, company.id)?.keyName ?? null;
        if (company !== undefined && keyName !== null && placedKey(workspace, company.id, (name) => store?.resolve(credentialRef(name)) ?? null) === null) {
          log(`AMC has no key for ${aiName(company.id)} yet. You get one at ${company.keyPage}. Paste it here. AMC does not show it and keeps it on this computer. Enter alone stops.`);
          if (!await keepKey(keyName, true)) return null;
        }
        const chosen = await chooseAi({
          closed, workspace, agentId: resolveAgentId(workspace, options.agentId), log, ask, pick: rowPicker({ plain: plainLines(workspace), log: io.log, ask }), refused: (ids) => refusedHere(workspace, ids),
          credentials: { resolve: (name) => store?.resolve(name) ?? null }, keepKey
        }, options.provider, options.baseUrl, asks);
        const at = chosen === null || chosen === "type" ? undefined : chosen.baseUrl ?? placeOf(workspace, chosen.provider)?.baseUrl, person = terminalPerson(workspace);
        const known = addressesOf(person).some(({ baseUrl }) => baseUrl === at);
        const kept = chosen !== null && chosen !== "type" && at !== undefined && at !== usualBase(chosen.provider) && chosen.model !== undefined && noteAddress(workspace, person, { provider: chosen.provider, baseUrl: at, model: chosen.model });
        if (chosen !== null && chosen !== "type" && chosen.baseUrl !== undefined && !known && chosen.baseUrl !== usualBase(chosen.provider))
          log(`${kept ? "AMC offers this address again in a terminal. For the page too" : "AMC did not keep this address for the next time. To name it for this folder"}, type once: ${renderNativeGuideCommand({ cwd: workspace, argv: ["amc", "models", "address", chosen.provider, chosen.baseUrl, "--yes"] })}`);
        return chosen;
      } catch { return "type"; } // the questions for the names say what is wrong with this folder or this file
      finally { await store?.close(); }
    },
    whose: async ({ workspace, agentId, credentialsHome: home, credentialsFile: file }, model) => {
      if (goesAroundProxy(workspace, process.env)) return null;
      const order = await usualAis(workspace, agentId), last = order.length > 0 ? null : listChats(workspace, resolveAgentId(workspace, agentId)).find(({ ai, name }) => ai !== null && name !== null)?.ai ?? null; // no name: with several accounts it can be somebody else's chat
      const companies = new Set((last === null ? order : [last]).map(({ provider }) => mainAi(provider))), refused = await refusedHere(workspace, [...companies]);
      const store = openStore({ projectDir: workspace, home, file, allowLocked: true });
      try {
        for (const company of companies) {
          const only = [...AI_COMPANIES.map(({ id }) => id), ...STUDIO_LOCAL_PROVIDERS].find(id => id === company && !refused.has(id));
          if (only !== undefined && (await myAis({ workspace, credentials: store, only })).some(({ models }) => models.some(({ id }) => id === model))) return only;
        }
        return null;
      } catch { return null; } // AMC asks for the company then
      finally { await store.close(); }
    },
    openaiWay: async ({ workspace, agentId }, model) => (await import("../studio/chatNext.js")).openaiWays(workspace, agentId)(model)
  };
}
