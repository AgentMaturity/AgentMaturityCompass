import { resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";

type Change = "USERS_CHANGED" | "HOUSE_RULES_CHANGED" | "SKILLS_CHANGED" | "HOOKS_CHANGED";
const pages = new Set<(scope: string, type: Change) => void>();

/** Skills belong to an AMC home. Accounts and signed rules belong to just one workspace. */
export function followHouse(workspace: string, emit: (type: Change) => void): () => void {
  const root = resolve(workspace), home = resolve(resolveAmcHome());
  const listener = (scope: string, type: Change) => {
    if (scope === (type === "SKILLS_CHANGED" ? home : root)) emit(type);
  };
  pages.add(listener);
  return () => { pages.delete(listener); };
}

export function houseChanged(scope: string, type: Change): void {
  for (const listener of pages) {
    try { listener(resolve(scope), type); } catch { /* A closed stream cannot undo a saved change. */ }
  }
}

/** Other routes that publish a rule on success. Reviews and comparisons never signal a save. */
export function writesHouseRule(path: string): boolean {
  return /^\/api\/v1\/(?:tools\/init|firewall\/(?:enable|migrate-signature)|policy\/(?:(?:action|approval)\/init|(?:action\/evidence-logic|scope-templates|pack)\/apply)|a4\/projects\/[^/]+\/stages\/adapt\/storage)$/.test(path);
}
