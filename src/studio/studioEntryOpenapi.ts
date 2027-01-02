import { jsonContent, type Paths, text } from "./protectedOpenapi.js";
import type { OpenApiOperation } from "./openapiTypes.js";

const redirect = (summary: string): OpenApiOperation => ({
  summary, security: [], tags: ["Console"], responses: { "308": { description: "Follow the relative Location header." } }
});

function otlp(signal: "traces" | "metrics" | "logs", field: string): OpenApiOperation {
  const encoding = signal === "traces" ? { "application/x-protobuf": { schema: { type: "string", format: "binary" } } } : {};
  const content = { ...jsonContent({ type: "object", properties: {
    [field]: { type: "array", items: { type: "object" } }
  } }), ...encoding };
  return {
    summary: "Receive OpenTelemetry " + signal, tags: ["Watch"], security: [{ leaseToken: [] }],
    description: "Use an OTLP/HTTP exporter with a hook:observe lease allowing /hooks/otlp/v1/" + signal +
      ". AMC records an application report. Use JSON up to 1 MiB, plain or gzip. " +
      (signal === "traces" ? "Trace receivers also accept protobuf outside JSON-only enrollments. Remote traces need explicit enablement and a dedicated project lease valid for at most ten minutes." :
        "This signal is local only."),
    requestBody: { required: true, content },
    responses: {
      "200": { description: "Export accepted in the request encoding.", content: { ...jsonContent({ type: "object" }), ...encoding } },
      "400": { description: "Invalid export." }, "401": { description: "A valid observation lease is required." },
      "403": { description: "The connection, project or region is outside this enrollment." },
      "413": { description: "Reduce the batch size." }, "415": { description: "Check the protocol and content encoding." },
      "429": { description: "Receiver or lease budget reached." }, "503": { description: "Recording unavailable." }
    }
  };
}

export function studioEntryOperations(): Paths {
  const recoveryRedirect = { "302": { description: "Local catalog recovery redirects to /console/a4. Sign in there to review the change." } };
  const home = (): OpenApiOperation => ({
    summary: "Open Studio", tags: ["Console"], security: [],
    description: "The page loads before sign-in. Reading workspace data still requires access.",
    responses: { ...recoveryRedirect, "200": { description: "Console home page.", content: { "text/html": { schema: text } } } }
  });
  const setup = "Use this endpoint directly on the same computer as Studio, with no forwarding proxy.";
  return {
    "/": { get: {
      summary: "Find the catalog recovery page", tags: ["Console"], security: [],
      description: "Only local catalog recovery redirects the root address. For a normal Studio session open /console/.",
      responses: { ...recoveryRedirect, "401": { description: "Sign-in required outside recovery." },
        "404": { description: "No root page outside recovery." } }
    } },
    "/console": { get: { summary: "Go to the Studio home page", tags: ["Console"], security: [],
      responses: { ...recoveryRedirect, "308": { description: "Follow the relative Location header." } } } },
    "/console/": { get: home() },
    "/console/home": { get: home() },

    "/console/dashboard": { get: redirect("Open the current Studio dashboard") },
    "/console/dashboard.html": { get: redirect("Open the current Studio dashboard") },
    "/console/score": { get: redirect("Review scores on the agent page") },
    "/health": { get: {
      summary: "Check Studio liveness", tags: ["Studio"], security: [],
      responses: { "200": { description: "Studio is responding." }, "429": { description: "Slow down the probe." } }
    } },
    "/auth/start": { post: {
      summary: "Use a private chat link once on this computer", tags: ["Sign in"], security: [],
      description: setup + " The link lasts ten minutes. The eight-hour session can chat without tools. A full session stays signed in.",
      parameters: [{ in: "header", name: "Origin", required: true, schema: text, description: "Same local HTTP origin as Studio." }],
      requestBody: { required: true, content: jsonContent({ type: "object", additionalProperties: false, required: ["code"],
        properties: { code: { ...text, minLength: 32, maxLength: 32, writeOnly: true } } }) },
      responses: {
        "200": { description: "Session set or kept.", content: jsonContent({ type: "object", required: ["ok"],
          properties: { ok: { const: true }, kept: { const: true } } }) },
        "403": { description: "START_LINK_DONE. The link cannot be used. Existing cookies stay in place." },
        "429": { description: "Too many attempts." }
      }
    } },
    "/auth/first-owner": {
      get: { summary: "Check first account setup", tags: ["Sign in"], security: [], description: setup,
        responses: { "200": { description: "First account state. During creation, finish in the original window. If a desktop code expires, reopen the app.", content: jsonContent({
          type: "object", required: ["setup"], properties: { setup: { enum: ["terminal-code", "command", "creating", "desktop-restart", "closed"] } }
        }) } }
      },
      post: { summary: "Create the first workspace owner with a one-time code", tags: ["Sign in"], security: [],
        description: setup + " Use the owner code from amc account or the desktop setup and a new password. Studio must be in owner mode without an account.",
        parameters: [{ in: "header", name: "Origin", required: true, schema: text, description: "Same local HTTP origin as the Studio listener." }],
        requestBody: { required: true, content: jsonContent({
          type: "object", required: ["code", "username", "password"], additionalProperties: false,
          properties: { username: { ...text, minLength: 1, maxLength: 128 }, code: { ...text, maxLength: 256, writeOnly: true },
            password: { ...text, format: "password", minLength: 12, maxLength: 1024, writeOnly: true } }
        }) },
        responses: { "201": { description: "Owner created. Sign in to continue." },
          "400": { description: "Check the username and password policy." }, "403": { description: "Setup is closed or the code or origin is invalid." } }
      }
    },
    "/auth/organisation": { get: {
      summary: "Read the line of the organisation and whom to ask", tags: ["Sign in"], security: [],
      description: "Open to everybody who reaches Studio, because whoever cannot sign in needs the contact most. Only these two texts of the organisation floor. Plain text, never a link.",
      responses: { "200": { description: "Null without an organisation floor, without a line, or when Studio cannot use the file.", content: jsonContent({
        type: "object", required: ["message"], properties: { message: { type: ["object", "null"], properties: { text, contact: { type: ["string", "null"] } } } }
      }) }, "429": { description: "Too many requests." } }
    } },
    "/v1/traces": { post: otlp("traces", "resourceSpans") },
    "/v1/logs": { post: otlp("logs", "resourceLogs") },
    "/v1/metrics": { post: otlp("metrics", "resourceMetrics") }
  };
}
