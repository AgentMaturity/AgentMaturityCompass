// What a step of a card does with one press: the route with its own check, who may, and what the page says meanwhile.
// The card beside the chat and the first screen of the older pages (./first.js) share it.
import { apiDownload, apiPost } from "../../api.js";

const AGENT = (id) => ({ scopeType: "AGENT", scopeId: id }), WORKERS = ["OWNER", "OPERATOR"];
export const RUNS = {
  score: { who: WORKERS, to: (id) => `/agents/${encodeURIComponent(id)}/full-score`, body: () => ({}), doing: "AMC measures this agent now. It can take two minutes." },
  // Only the AI that the person read about in the facts of the card gets the questions.
  shield: { who: WORKERS, to: () => "/assurance/run", body: (id, { ai }) => ({ ...AGENT(id), pack: "security-starter", ...(ai && { ai }) }), doing: "AMC tries its tricks on this agent now. It can take some minutes." },
  comply: { who: ["OWNER"], to: () => "/api/v1/compliance/init", body: () => ({}), doing: "AMC begins the list now. It takes a moment." },
  passport: { who: WORKERS, to: () => "/passport/create", body: AGENT, doing: "AMC makes the passport now. It takes some seconds." },
  "passport-file": { who: ["OWNER"], file: (id) => `/api/v1/passports/file?agentId=${encodeURIComponent(id)}`, doing: "AMC checks the passport and saves the file." }
};
/** One press. A file goes to the downloads of this browser, and `saved` says its name. */
export const runStep = async (what, agent, step) => RUNS[what].file ? { saved: `Saved ${await apiDownload(RUNS[what].file(agent))} to your downloads. You can give it to somebody else.` }
  : apiPost(RUNS[what].to(agent), RUNS[what].body(agent, step));
export const may = (me, run) => me?.isAdmin === true || RUNS[run].who.some((role) => me?.roles?.includes(role));
export const whoMay = (run) => RUNS[run].who.length > 1 ? "An owner or an operator can do this" : "An owner can do this";

export const failed = (error, what) => (what === "shield" && error.status === 409) || (what === "passport-file" && [403, 404, 503].includes(error.status)) ? error.message
  : error.status === 403 ? "Your current sign-in cannot do this. Ask an owner."
  : error.status === 423 ? "AMC’s key store is locked. Unlock it on the computer where AMC runs, with “amc vault unlock”, then try again."
    : error.status === 429 ? "AMC is busy. Try again in a moment."
      : error.status ? "AMC could not finish this. Open the whole page to see more." : "AMC did not answer. Look at the card again before you start it a second time.";
