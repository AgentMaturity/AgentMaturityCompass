// Makes the project of a new agent and writes its job down, for the page "Let an agent do this" and for the box in Chat.
import { apiNativeRequest } from "../api.js";
import { definiteNativeSubmissionRefusal } from "../nativeTaskSubmission.js";

const projects = "/api/v1/a4/projects";
const post = (me, path, body) => apiNativeRequest(projects + path, { method: "POST", body, nativeCsrfToken: me.nativeCsrfToken });

/**
 * Two records, one after the other. When AMC does not answer, `kept` holds what was sent: give it to the next try, and AMC
 * makes nothing twice. `source` is the finished answer that the job comes from: AMC checks it and keeps its number only.
 * @returns {Promise<{ projectId?: string, error?: any, changed?: boolean, kept?: object }>} `error` when it is not finished
 */
export async function sendJob(me, { name, job, source }, kept = {}) {
  let { projectId, seq, answer } = kept;
  const create = kept.create ?? { clientRequestId: crypto.randomUUID(), name, expertise: "novice", ...(source && { fromChat: source }) };
  try {
    if (!projectId) ({ projectId, seq } = await post(me, "", create));
    const path = "/" + encodeURIComponent(projectId);
    if (!answer && kept.projectId) seq = (await apiNativeRequest(projects + path)).headSeq;
    answer ??= { clientRequestId: crypto.randomUUID(), expectedHeadSeq: seq, answers: [{ questionId: "agent", value: `${name}: ${job}` }] };
    await post(me, path + "/stages/aspire/answers", answer);
    return { projectId };
  } catch (error) {
    const changed = error.code === "CHAT_CHANGED";
    const uncertain = !changed && !definiteNativeSubmissionRefusal(error, kept.uncertain) && Boolean(answer || !projectId);
    return { error, changed, kept: { projectId, seq, uncertain, create: uncertain ? create : null, answer: uncertain ? answer : null } };
  }
}
