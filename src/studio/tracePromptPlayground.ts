import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { PERSONA_REFUSAL_TEXT, personaDigest, personaRefusal } from "../evolve/evolvePatch.js";
import { readBoundedBody } from "../gateway/requestBody.js";
import { interpolatePromptText } from "../prompt/assembly/interpolate.js";
import { PromptAssemblyError } from "../prompt/assembly/promptErrors.js";
import { VARIABLE_NAME_PATTERN } from "../prompt/assembly/promptTypes.js";
import type { ProjectedSpan } from "../watch/traceProjection.js";

export const TRACE_PLAYGROUND = "/trace-playground";
export const playgroundFields = new Set(["agent", "project", "lease", "event"]);
const text = z.string().max(16384);
const input = z.strictObject({
  baseline: text, candidate: text.min(1),
  variables: z.record(z.string().max(64).regex(VARIABLE_NAME_PATTERN), z.string().max(1024))
    .refine(values => Object.keys(values).length <= 32, "Use at most 32 variables."),
});

const escape = (value: string) => value.replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]!));

function page(span: ProjectedSpan, csrf: string): string {
  const params = new URLSearchParams({ project: span.projectId, agent: span.agentId, sourceLease: span.leaseId, event: span.eventId });
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Prompt playground · AMC</title><link rel="stylesheet" href="console/assets/projectTracePage.css"><script defer src="console/assets/tracePromptPlayground.js"></script></head><body><main>'
    + '<h1>Prompt playground</h1><p>Write a candidate persona and compare its rendered instructions locally. Model execution and release require separate operator actions.</p>'
    + '<p>Source <a href="trace-investigation?' + escape(params.toString()) + '">' + escape(span.projectId) + ' / ' + escape(span.agentId) + ' / span ' + escape(span.spanId) + '</a></p>'
    + '<p><a href="prompt-stages?' + escape(new URLSearchParams({ agent: span.agentId, project: span.projectId }).toString()) + '">Manage prompt stages for this agent</a></p>'
    + '<form id="prompt-editor" data-csrf="' + escape(csrf) + '" autocomplete="off">'
    + '<label>Baseline template (optional)<textarea name="baseline" rows="4" maxlength="16384"></textarea></label>'
    + '<label>Open a local candidate text file<input type="file" name="file" accept=".txt,text/plain"></label>'
    + '<label>Candidate template<textarea name="candidate" required rows="6" maxlength="16384"></textarea></label>'
    + '<label>Variables as a JSON object<textarea name="variables" rows="3" maxlength="65536" aria-describedby="variable-help">{}</textarea></label>'
    + '<p id="variable-help">Use {{name}} in a template and supply its string value, for example {"name":"support"}.</p>'
    + '<p><button type="submit" value="preview">Compare prompts</button> <button type="submit" value="download">Download candidate text</button></p></form>'
    + '<p role="status" id="prompt-status" tabindex="-1"></p>'
    + '<section id="comparison" hidden><h2>Rendered comparison</h2><p id="difference"></p>'
    + '<h3>Baseline</h3><pre id="baseline-preview"></pre><h3>Candidate</h3><pre id="candidate-preview"></pre><p id="candidate-digest"></p>'
    + '</section></main></body></html>';
}

class InvalidPrompt extends Error {}

function compare(workspace: string, agent: string, data: z.infer<typeof input>) {
  const render = (name: string, raw: string) => {
    const rendered = interpolatePromptText({ name, text: raw }, data.variables, "section").replace(/\r\n?/g, "\n");
    if (Buffer.from(rendered, "utf8").toString("utf8") !== rendered) throw new InvalidPrompt("Use valid Unicode text.");
    if (Buffer.byteLength(rendered) > 16 * 1024) throw new InvalidPrompt("A rendered persona must fit in 16 KiB.");
    return rendered;
  };
  const baseline = data.baseline === "" ? null : render("baseline", data.baseline);
  const candidate = render("candidate", data.candidate);
  if (/\{\{[a-z][a-z0-9_]*\}\}/.test(candidate)) throw new InvalidPrompt("Remove nested variable references before exporting the rendered persona.");
  const refusal = personaRefusal(workspace, agent, candidate);
  if (refusal) throw new InvalidPrompt(PERSONA_REFUSAL_TEXT[refusal]);
  let firstChangedLine: number | null = null;
  if (baseline !== null && baseline !== candidate) {
    const a = baseline.split("\n"), b = candidate.split("\n");
    let i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    firstChangedLine = i + 1;
  }
  return { baseline, candidate, firstChangedLine, candidateSha256: personaDigest(candidate) };
}

/** Author input stays in the request. Each preview and download reopens its exact signed source. */
export async function serveTracePromptPlayground(
  req: IncomingMessage, res: ServerResponse, workspace: string, csrf: string,
  source: () => ProjectedSpan | null, recheck: () => void,
): Promise<true> {
  const json = (code: number, data: unknown) => {
    res.statusCode = code;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
    return true as const;
  };
  let data: z.infer<typeof input> | undefined;
  if (req.method === "POST") {
    if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      return json(415, { error: "JSON is required." });
    const bytes = await readBoundedBody(req, 320 * 1024);
    if (!bytes) {
      res.setHeader("Connection", "close");
      res.once("finish", () => req.destroy());
      return json(413, { error: "Prompt inputs exceed the request limit." });
    }
    let raw: unknown;
    try { raw = JSON.parse(bytes.toString("utf8")); }
    catch { return json(400, { error: "Invalid JSON." }); }
    const parsed = input.safeParse(raw);
    if (!parsed.success) return json(422, { error: "Supply bounded templates and up to 32 named string variables." });
    data = parsed.data;
  }
  recheck();
  const span = source();
  if (!span) return json(404, { error: "Selected span unavailable." });
  if (!data) {
    const html = page(span, csrf);
    recheck();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.end(html);
    return true;
  }
  try {
    const result = compare(workspace, span.agentId, data);
    recheck();
    return json(200, result);
  } catch (err) {
    if (err instanceof PromptAssemblyError || err instanceof InvalidPrompt) return json(422, { error: err.message });
    throw err;
  }
}
