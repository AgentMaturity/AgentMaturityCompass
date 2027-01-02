/** The settings about a web search count only in a chat that may look things up. How they reach its program: src/llm/web/webRequestRules.ts. */
import type { ChatAi, ChatOptions } from "./option.js";

const searching = <V>({ tools }: ChatAi, value: V): V | null => tools === "web" ? value : null;
export const WEB_SEARCH: ChatOptions = {
  "web.searches": { narrow: searching, program: () => ({}) },
  "web.only-sites": { narrow: searching, program: () => ({}) },
  "web.never-sites": { narrow: searching, program: () => ({}) }
};
