import { normalizeAgentId } from "../fleet/paths.js";
import { randomUUID } from "node:crypto";
import type { IntegrationFramework, IntegrationScaffold } from "./integrationScaffold.js";

// One small, dependency-free reporter in each generated Python file. No request
// values, user headers, prompts, responses or exception text go to Studio.
function pythonReport(framework: IntegrationFramework, event: "model_callback" | "response_prepared") {
  return String.raw`import http.client
import json
import os
import re
import sys
import uuid


def _report():
    base = os.environ.get("AMC_BRIDGE_URL", "")
    lease = os.environ.get("AMC_LEASE")
    local = re.fullmatch(r"http://(127\.0\.0\.1|\[::1\]):([0-9]{1,5})", base)
    if not local or not lease or not 0 < int(local[2]) <= 65535:
        print("AMC report skipped. Start the app with amc adapters run and a local Studio.", file=sys.stderr)
        return
    session = "report-" + uuid.uuid4().hex
    body = json.dumps({
        "sessionId": session, "eventType": "agent_stdout", "complete": True,
        "payload": {"framework": "${framework}", "event": "${event}"}
    })
    connection = http.client.HTTPConnection(local[1].strip("[]"), int(local[2]), timeout=2)
    try:
        connection.request("POST", "/bridge/telemetry", body, {
            "Content-Type": "application/json", "x-amc-lease": lease
        })
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError()
        receipt = json.loads(response.read(4096))
        if (not isinstance(receipt, dict) or receipt.get("ok") is not True
                or receipt.get("sessionId") != session or not receipt.get("eventId")):
            raise ValueError()
    except (OSError, ValueError, http.client.HTTPException):
        print("AMC could not confirm this report. Check Studio and the lease.", file=sys.stderr)
    finally:
        connection.close()

`;
}

function reportInstructions(agentId: string): string[] {
  return [
    "Start the local Studio with amc up. Run your program in that workspace with amc adapters run.",
    "The workspace owner can sign the example profile below in a fresh test workspace. This replaces its agent profile. Change the route and model to match your approved client.",
    `amc adapters configure --agent ${agentId} --adapter generic-cli --route /openai --model gpt-4o-mini --model-only --allow-reports`,
    "The adapter sets AMC_BRIDGE_URL and supplies AMC_LEASE to your program. The bridge requires a valid lease.",
    "Only the framework and event name are reported. These reports are self-reported, and a reporting failure does not stop the app.",
    "Review the report in Records. Check your own access controls and route model calls through the gateway separately."
  ];
}

const middleware = `import type { IncomingMessage, ServerResponse } from "node:http";
import { reportResponse } from "./amcReport.ts";

// This records a self-report only. Authenticate and authorize requests separately.
export function amcEvidenceMiddleware() {
  return (_request: IncomingMessage, response: ServerResponse, next: () => void) => {
    response.once("finish", () => { void reportResponse(); });
    next();
  };
}
`;

const expressReport = String.raw`import { randomUUID } from "node:crypto";
import { request } from "node:http";

// Use the adapter's own lease. Never forward a visitor's headers or request data.
export async function reportResponse() {
  const base = process.env.AMC_BRIDGE_URL ?? "";
  const lease = process.env.AMC_LEASE;
  const local = /^http:\/\/(127\.0\.0\.1|\[::1\]):([0-9]{1,5})$/u.exec(base);
  if (!lease || !local || Number(local[2]) < 1 || Number(local[2]) > 65535) {
    console.warn("AMC report skipped. Start the app with amc adapters run and a local Studio.");
    return;
  }
  const sessionId = "report-" + randomUUID();
  const body = JSON.stringify({
    sessionId, eventType: "agent_stdout", complete: true,
    payload: { framework: "express", event: "response_finished" }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const req = request(base + "/bridge/telemetry", {
        method: "POST", agent: false, signal: AbortSignal.timeout(2000),
        headers: { "Content-Type": "application/json", "x-amc-lease": lease }
      }, response => {
        response.on("error", reject);
        let text = "";
        response.setEncoding("utf8");
        response.on("data", part => {
          if (text.length + part.length > 4096) { response.destroy(); reject(); return; }
          text += part;
        });
        response.on("end", () => {
          try {
            const receipt = JSON.parse(text);
            if (response.statusCode === 200 && receipt?.ok === true &&
                receipt.sessionId === sessionId && receipt.eventId) resolve();
            else reject();
          } catch { reject(); }
        });
      });
      req.on("error", reject);
      req.end(body);
    });
  } catch { console.warn("AMC could not confirm this report. Check Studio and the lease."); }
}
`;

function python(framework: IntegrationFramework): { path: string; description: string; content: string; install: string[] } {
  switch (framework) {
    case "fastapi":
      return {
        path: "middleware/amc_middleware.py", description: "Report when FastAPI prepares a response",
        install: [
          "from middleware.amc_middleware import AMCEvidenceMiddleware",
          "app.add_middleware(AMCEvidenceMiddleware)"
        ],
        content: `import asyncio
from starlette.middleware.base import BaseHTTPMiddleware
${pythonReport(framework, "response_prepared")}
class AMCEvidenceMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        response = await call_next(request)
        await asyncio.to_thread(_report)
        return response
`
      };
    case "flask":
      return {
        path: "middleware/amc_flask.py", description: "Report when Flask prepares a response",
        install: ["from middleware.amc_flask import init_amc", "init_amc(app)"],
        content: `from flask import Flask
${pythonReport(framework, "response_prepared")}
def init_amc(app: Flask):
    @app.after_request
    def amc_after_request(response):
        _report()
        return response
`
      };
    case "langchain":
      return {
        path: "callbacks/amc_callback.py", description: "Report the end of a LangChain model callback",
        install: ["from callbacks.amc_callback import AMCCallbackHandler",
          'Pass callbacks=[AMCCallbackHandler()] to your model or use the callbacks setting on invoke.'],
        content: `from langchain_core.callbacks import BaseCallbackHandler
${pythonReport(framework, "model_callback")}
class AMCCallbackHandler(BaseCallbackHandler):
    def on_llm_end(self, response, **kwargs):
        _report()
`
      };
    case "llamaindex":
      return {
        path: "callbacks/amc_llamaindex.py", description: "Report the end of a LlamaIndex model callback",
        install: ["from callbacks.amc_llamaindex import AMCLlamaIndexHandler",
          "from llama_index.core.callbacks import CallbackManager",
          "Pass callback_manager=CallbackManager([AMCLlamaIndexHandler()]) to your LLM."],
        content: `from llama_index.core.callbacks import CBEventType
from llama_index.core.callbacks.base_handler import BaseCallbackHandler
${pythonReport(framework, "model_callback")}
class AMCLlamaIndexHandler(BaseCallbackHandler):
    def __init__(self):
        super().__init__(event_starts_to_ignore=[], event_ends_to_ignore=[])

    def start_trace(self, trace_id=None):
        pass

    def end_trace(self, trace_id=None, trace_map=None):
        pass

    def on_event_start(self, event_type, payload=None, event_id="", parent_id="", **kwargs):
        return event_id

    def on_event_end(self, event_type, payload=None, event_id="", **kwargs):
        if event_type == CBEventType.LLM:
            _report()
`
      };
    default: throw Error("Unknown Python framework.");
  }
}

export function bridgeTemplate(framework: IntegrationFramework, agentId: string): IntegrationScaffold {
  if (normalizeAgentId(agentId) !== agentId) throw Error("Choose an existing agent identifier.");
  const base = { scaffoldId: `scaffold_${randomUUID().slice(0, 12)}`, createdTs: Date.now(), framework };
  const reports = reportInstructions(agentId);
  if (framework === "express") {
    return {
      ...base, language: "typescript",
      files: [
        { path: "src/middleware/amcMiddleware.ts", content: middleware, description: "Report the end of an Express response" },
        { path: "src/middleware/amcReport.ts", content: expressReport, description: "Send a minimal report to local Studio" }
      ],
      instructions: [
        "In an Express app using Node 22.23.1 or newer with TypeScript support, import amcEvidenceMiddleware from ./src/middleware/amcMiddleware.ts.",
        "After authentication and before your routes, add app.use(amcEvidenceMiddleware()).",
        ...reports, `Replace app.ts in amc adapters run --agent ${agentId} --adapter generic-cli -- node app.ts.`
      ]
    };
  }
  if (framework === "generic-http" || framework === "custom") {
    const guide = `# Send an application report

Start Studio in your workspace. Replace app.py in amc adapters run --agent ${agentId} --adapter generic-cli -- python3 app.py.
Use the local Studio origin in AMC_BRIDGE_URL. Never forward a visitor's token, use a proxy or follow a redirect.
Send a POST to /bridge/telemetry with Content-Type application/json.
Set the x-amc-lease header to AMC_LEASE in memory. Keep this credential out of logs.

Generate a fresh random identifier for each report. Here is one example body.

    {"sessionId":"report-8e8a78c2-5313-4dab-9dd7-830319454f0f","eventType":"agent_stdout","complete":true,"payload":{"event":"response_finished"}}

Check for HTTP 200, ok true, a matching sessionId and an eventId. On failure, warn the operator without printing credentials or the response body.
This records a self-reported event. Model requests must pass through the AMC gateway to be observed separately.
`;
    return { ...base, framework: "generic-http", language: "generic",
      files: [{ path: "amc-integration-guide.md", content: guide, description: "Report an event over local HTTP" }],
      instructions: ["Read amc-integration-guide.md and integrate the report in your application.", ...reports] };
  }
  const example = python(framework);
  return { ...base, language: "python",
    files: [{ path: example.path, content: example.content, description: example.description }],
    instructions: ["In your existing Python app, use the following imports and settings.", ...example.install,
      ...reports, `Replace app.py in amc adapters run --agent ${agentId} --adapter generic-cli -- python3 app.py.`] };
}
