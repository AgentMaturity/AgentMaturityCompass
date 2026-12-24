import { apiPost } from "../api.js";
import { stillHere } from "../self/reads.js";
import { refresh } from "../home/read.js";
import { failure } from "./actions.js";
import { selected } from "./facts.js";

export function result(body) {
  if (!body?.ok) return "AMC could not finish the score. Check the records before trying again.";
  if (body.structured?.signed === false) return "The score ran, but AMC could not sign it, so it does not count.";
  return "Assessment finished.";
}

async function runScore(_, __, api) {
  const s = api.state;
  if (s.writing || s.example || s.signedOut || !selected(s).score) return;
  api.draw({ writing: true, ticket: null, message: "Running the full score. This can take two minutes." });
  let message;
  try {
    if (!await stillHere(api)) return;
    message = result(await apiPost(`/agents/${encodeURIComponent(s.id)}/full-score`, {}));
  } catch (error) {
    if (error.status === 401) return api.draw({ signedOut: true, writing: false });
    message = error.status === 422 ? /120000|timed out/i.test(error.message)
      ? "Two minutes passed. Check the records before trying again."
      : "AMC could not finish the score. Check the setup and the records." : failure(error);
  }
  api.draw({ writing: false, message, assessment: undefined, scoreLimits: undefined, nightTests: undefined });
  await refresh(api, ["assessment", ...(s.page === "score" ? ["sets"] : ["waiting", "rules"])]);
}

export const scoreActs = {
  runScore,
  example(_, __, api) { if (!api.state.writing) api.draw({ example: !api.state.example, message: "" }); }
};
