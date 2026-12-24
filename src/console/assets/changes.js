// The page Changes: what an answer or a chat changed in the files of this folder (src/api/changesRouter.ts). It only reads.
import { apiNativeRequest } from "./api.js";
import { changesView } from "./changes/view.js";
import { start } from "./look/frame.js";
import { plainErrorText } from "./plainError.js";

const query = new URLSearchParams(location.search);
const chat = query.get("chat") ?? "", agent = query.get("agent") || "default", answer = /^[1-9]\d{0,5}$/.test(query.get("answer") ?? "") ? query.get("answer") : null;
const NO_CHAT = "This page shows the changes of one chat. Open the chat and press What changed.";

/** The list for one choice. A refusal of AMC has its own words, and the page stays. */
async function read(scope) {
  if (!/^[a-f0-9]{64}$/.test(chat)) return { scope, data: null, failure: NO_CHAT };
  const which = new URLSearchParams({ chat, ...(agent !== "default" && { agentId: agent }), ...(scope === "answer" && { answer }) });
  try {
    return { scope, failure: "", data: await apiNativeRequest(`/api/v1/changes${scope === "git" ? "/git" : ""}?${which}`, { signal: AbortSignal.timeout(60_000) }) };
  } catch (error) {
    if (error.status === 401) throw error;
    return { scope, data: null, failure: /^(CHAT_|CHANGES_|INPUT_INVALID)/.test(error.code ?? "") ? error.message : plainErrorText(error) };
  }
}

const pro = () => document.documentElement.dataset.depth === "pro";
const wide = matchMedia("(min-width: 1000px)");

void start({
  page: "changes", title: "Changes", place: "chat", render: changesView,
  load: async () => ({ chat, agent, answer, side: pro() && wide.matches, ...await read(answer ? "answer" : "chat") }),
  acts: {
    "h-scope": async (scope, _, api) => { api.draw(await read(scope)); api.say(document.querySelector(".lede h1")?.innerText ?? ""); },
    "h-side": (side, _, api) => api.draw({ side: side === "two" })
  },
  // Two columns belong to Pro. Whoever goes back to Simple gets one column again.
  mount: (_, api) => {
    const look = new MutationObserver(() => { if (!pro() && api.state.side) api.draw({ side: false }); });
    look.observe(document.documentElement, { attributeFilter: ["data-depth"] });
    return () => look.disconnect();
  }
});
