import { z } from "zod";
import { reviewSubmission, traceCaseDraftInput } from "../casebooks/traceCaseInputs.js";
import { controlPaths, operators } from "./controlOpenapi.js";
import { mutationHeaders } from "./nativeTaskOpenapi.js";
import { projectTraceReadScope, traceFilterSchemas } from "./projectTraceOpenapi.js";
import { flag, integer, jsonContent, object, text, type Paths } from "./protectedOpenapi.js";
import { playgroundInput, stageAction, stageName } from "./tracePromptInputs.js";

const input = (schema: z.ZodType) => {
  const { $schema: _dialect, ...fields } = z.toJSONSchema(schema, { io: "input" });
  return fields;
};
const page = { "text/html": { schema: text } };
const headers = mutationHeaders.map(header => ({ ...header, required: true }));
const digest = { ...text, pattern: "^[a-f0-9]{64}$" };
const scope = { agent: text, project: traceFilterSchemas.project! };
const member = {
  access: ["OWNER", "VIEWER", "AUDITOR", "OPERATOR"] as const, sessionOnly: true, download: page
};
const readScope = projectTraceReadScope + " For a hosted request send the configured host identity cookie together with the amc_session workspace cookie. ";
const editor = { access: operators, sessionOnly: true };
const editScope = "A local operator needs a project grant. A local owner can also use this page. ";
const prompt = { ...editor, query: { ...scope, lease: text, event: text }, requiredQuery: ["agent", "project", "lease", "event"] };
const stage = { ...editor, query: { ...scope, agent: input(stageName), stage: { ...input(stageName), default: "canary" } },
  requiredQuery: ["agent", "project"] };
const draft = object({ id: digest, created: flag, rubricSha256: digest });

export function traceControls(): Paths {
  return controlPaths("Trace review", [
    { method: "GET", path: "/trace-investigation", summary: "Investigate reported activity", ...member,
      description: readScope + "Use view to resume a saved investigation. Start a new investigation when changing filters.",
      query: { ...traceFilterSchemas, event: text, view: digest, sourceLease: text, originEvent: text } },
    { method: "GET", path: "/trace-metrics", summary: "Browse or sample a metric definition", ...member,
      description: readScope + "Use after for the next page or revision for one metric, never both. The optional end is an epoch time in milliseconds.",
      query: { ...scope, revision: digest, end: { ...integer, minimum: 0 }, after: digest }, requiredQuery: ["agent", "project"] },
    { method: "GET", path: "/trace-playground", summary: "Open a prompt comparison for a selected span", ...prompt,
      description: editScope, download: page },
    { method: "POST", path: "/trace-playground", summary: "Compare two rendered templates without calling a model", ...prompt,
      description: editScope + "Supply up to 32 named string variables. No prompt is applied here.",
      headers, body: input(playgroundInput),
      data: object({ baseline: { type: ["string", "null"] }, candidate: text, candidateSha256: digest, firstChangedLine: { type: ["integer", "null"] } }),
      responses: { "422": { description: "Invalid template, variable or candidate." } } },
    { method: "GET", path: "/prompt-stages", summary: "Read prompt history and candidate snapshots", ...stage,
      description: editScope, download: page },
    { method: "POST", path: "/prompt-stages", summary: "Review, edit, test or apply a prompt", ...stage,
      description: editScope + "Applying a prompt is workspace-wide. Prepare the change and obtain independent human approval for that exact transition. Approval must still be current at publication. Send the reviewed subject digest and the same expected head. A stream request sends the test prompt to the configured local model and records the conversation.",
      headers, body: input(stageAction), download: { ...jsonContent(object({})), "application/x-ndjson": { schema: text } } },
    { method: "GET", path: "/trace-reviews", summary: "Open my review assignments or one case", access: "session",
      description: "Use a tracked local human session. Omit both fields for the first page. Use either case or after for a subsequent read.",
      query: { case: digest, after: digest }, download: page },
    { method: "POST", path: "/trace-reviews", summary: "Label an assigned case or recuse yourself", access: "session",
      description: "Use the sequence and rubric digest from your current assignment. The JSON body can contain up to 49,152 bytes.",
      headers, body: input(reviewSubmission), data: object({ message: text }) },
    { method: "POST", path: "/trace-reviews/drafts", summary: "Assign a trace case to two distinct reviewers", ...editor,
      description: editScope + "Choose two other active people. Submit the source, dataset head and prompt together. The body can contain up to 192 KiB.",
      headers, body: input(traceCaseDraftInput), data: draft, status: 201,
      responses: { "200": { description: "The same case already exists.", content: jsonContent(draft) } } }
  ]);
}
