import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { BRIDGE_MODEL_ENDPOINTS } from "../../src/bridge/bridgeModelRouter.js";
import { leasedHookPaths } from "../../src/bridge/leasedHookRoutes.js";
import { concreteOperations } from "./routeOperations.js";
import { routeNames, routeRegex, scanDispatch, type Exceptions, type Inventory } from "./routeInventory.js";

/** These routes run before Studio's shared gate, perform a scoped read or establish a host session.
 * Adding, moving or removing an exception requires an explicit review of this list. */
export const reviewedAccess: Exceptions = {
  "before GET /": "Local recovery redirects to the sign-in shell without workspace data",
  "before GET /console": "Local recovery redirects to the sign-in shell without workspace data",
  "before GET /console/": "Local recovery redirects to the sign-in shell without workspace data",
  "before GET /console/home": "Local recovery redirects to the sign-in shell without workspace data",
  "before GET /favicon.ico": "Static icon",
  "before * /console/*": "Static console assets and sign-in shell",
  "before * /health": "Liveness probe",
  "before * /healthz": "Liveness probe",
  "before * /readyz": "Readiness probe",
  "before * @handleDecisionReadRoute": "Checks current human access on the requested resource",
  "before * @handleTraceReviewRoute": "Review credentials and browser admission inside the handler",
  "before * @handleProjectTraceRoute": "Project membership and signed Studio identity inside the handler",
  "before * /api/v1/*": "Delegates to the versioned API policy and its separately checked public list",
  "before GET /events/org": "Authenticates the event stream independently",
  "before GET /console/snapshot": "Authenticates the snapshot independently",
  "before * @isOtlpPath": "Telemetry receiver applies its own ingress credentials",
  "before * /bridge/*": "Bridge checks its own lease and scope",
  "before POST /auth/start": "One-use direct local chat link",
  "before * /auth/first-owner": "One-time local owner setup",
  "before POST /pair/create": "The owner or operator may pair an agent. LAN login pairing requires the owner.",
  "before POST /pair/redeem": "Consumes a pairing code",
  "before POST /pair/claim": "Completes an existing pairing challenge",
  "before POST /auth/login": "Establishes the caller's session",
  "before GET /auth/owner-check": "Owner sign-in discovery",
  "before POST /auth/owner-check": "Verifies owner credentials for setup",
  "before GET /auth/sessions": "Requires an active cookie and lists only the caller's sign-ins",
  "before POST /auth/logout": "Ends only the caller's sign-ins after matching the active cookie",
  "before GET /auth/me": "Returns the caller's current identity",
  "before GET /auth/organisation": "The organisation's own contact text for people who cannot sign in",
  "before POST /feedback/ingest": "Checks the operator session or webhook signature",
  "before POST /outcomes/ingest": "Checks the operator session or webhook signature",
  "before POST /value/ingest/webhook": "Authenticates the webhook at ingestion",
  "host * /host/healthz": "Host liveness without tenant data",
  "host * /host/readyz": "Public counts. Workspace detail requires host identity and membership.",
  "host * /healthz": "Root alias for host liveness",
  "host * /readyz": "Root alias for host readiness",
  "host * /api": "Redirects to the configured workspace where access is checked",
  "host * /api/*": "Redirects API calls to the configured workspace",
  "host * /console/*": "Redirects to the configured workspace console",
  "host * /events/*": "Redirects to the workspace event handler",
  "host * /host/api/auth/*": "Refuses invalid identity configuration before authentication",
  "host GET /host/api/owner-check": "Host owner sign-in discovery",
  "host POST /host/api/owner-check": "Host owner credential check",
  "host POST /host/api/login": "Establishes the caller's session",
  "host POST /host/api/auth/login": "Establishes the caller's session",
  "host GET /host/api/auth/providers": "Identity provider discovery",
  "host POST /host/api/auth/logout": "Ends the caller's own session",
  "host POST /host/api/logout": "Ends the caller's own session",
  "host GET /host/api/auth/oidc/{}/login": "Redirects to the identity provider",
  "host GET /host/api/auth/oidc/{}/callback": "Receives a single-use sign-in response",
  "host GET /host/api/auth/saml/{}/metadata": "Legacy identity metadata",
  "host GET /host/api/auth/saml/{}/login": "Legacy identity redirect",
  "host POST /host/api/auth/saml/{}/acs": "Legacy signed response handler"
};

export const publicPaths = ["/api/v1/chat/completions", "/api/v1/completions", "/api/v1/embeddings", "/api/v1/health"];
export const publicPrefixes = ["/api/v1/health"];

function read(path: string): string { return readFileSync(path, "utf8"); }

/** Follow the actual imports instead of assuming a file suffix. Some domains span multiple handlers. */
function importedHandlers(path: string, text: string) {
  const module = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const functions = new Map<string, string>();
  for (const statement of module.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const { name } of bindings.elements) {
      if (!/^(?:handle\w+|console\w+)Route$/.test(name.text)) continue;
      functions.set(name.text, posix.join(posix.dirname(path), statement.moduleSpecifier.text.replace(/\.js$/, ".ts")));
    }
  }
  return functions;
}

export function requestInventory(): Inventory {
  const studio = "src/studio/studioServer.ts";
  const host = "src/workspaces/workspaceRouter.ts";
  const result = scanDispatch("studio", studio, read(studio));
  const add = (data: Inventory) => {
    result.routes.push(...data.routes);
    result.problems.push(...data.problems);
  };
  add(scanDispatch("host", host, read(host)));
  const api = "src/api/index.ts";
  const source = read(api);
  const handlers = importedHandlers(api, source);
  // The addresses of a person's own pages stand in a list of their own (PERSON_ROUTES), which index.ts takes in whole.
  const own = "src/api/personRoutes.ts";
  const modules = new Set([...handlers.values(), ...importedHandlers(own, read(own)).values()]);
  // The sole inline route is health. New handlers must be followed or explicitly classified.
  const file = ts.createSourceFile(api, source, ts.ScriptTarget.Latest, true);
  function checkHandler(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "handler") {
      const fn = node.initializer.getText();
      const handler = /\b(handle\w+Route)\b/.exec(fn)?.[1];
      if (handler && handlers.has(handler)) return;
      if (fn.includes("buildHealthPayload(") && node.parent.getText().includes("id: 'health'")) {
        result.routes.push({ method: "GET", path: "/api/v1/health", where: api + ":health", access: "api", checks: [] });
      } else result.problems.push("Unclassified versioned API handler " + fn.slice(0, 75));
    }
    ts.forEachChild(node, checkHandler);
  }
  checkHandler(file);
  for (const file of modules) {
    const text = read(file);
    for (const nested of importedHandlers(file, text).values()) modules.add(nested);
    const data = scanDispatch("api", file, text);
    if (!data.routes.length) result.problems.push(file + " has no classified API routes");
    add(data);
  }
  return result;
}

const fixedBridgeScopes = new Map([
  ["/bridge/hooks/aep/0.1/correlation", "hook:observe"], ["/bridge/hooks/aep/0.1/events", "hook:observe"],
  ["/bridge/hooks/control/v1", "hook:control"], ["/bridge/evidence", "bridge:report"], ["/bridge/telemetry", "bridge:report"]
]);

// In addition to the live refusal tests, require an explicit decision for new
// fixed branches. Paths in the model and leased hook tables use their own handlers.
function checkBridgePermission(path: string, branch: string): void {
  if (path === "/bridge/health") return;
  if (path === "/bridge/lease/verify") {
    if (!branch.includes("verifyBridgeLease(") || !branch.includes("!verification.ok")) throw new Error("Check Bridge permission for " + path);
    return;
  }
  const expected = fixedBridgeScopes.get(path);
  const call = /const auth = verifyBridgeLease\(\{([^}]+)\}\);\s+if \(!auth\.ok \|\| !auth\.payload\)/.exec(branch);
  if (!expected || !call || !call[1]!.includes('requiredScope: "' + expected + '"')) throw new Error("Check Bridge permission for " + path);
}

/** Expand the Studio prefix against the actual handlers, including fixed verbs.
 * A provider path parameter must keep its literal action suffix. */
export function bridgeNames(server = read("src/bridge/bridgeServer.ts")): string[] {
  const source = server.slice(server.indexOf("export async function handleBridgeRequest("), server.indexOf("export async function startBridgeServer("));
  const constants = new Map(["hookControl", "hookIngress"].flatMap(file =>
    [...read("src/bridge/" + file + ".ts").matchAll(/export const ([A-Z_]+_PATH) = "(\/bridge\/[^"]+)";/g)]
      .map(m => [m[1]!, m[2]!] as const)));
  const fixed = [...source.matchAll(/if \(options\.pathname === ("[^"]+"|[A-Z_]+)\) \{\s+if \(\(options\.req\.method \?\? "[A-Z]+"\)\.toUpperCase\(\) !== "([A-Z]+)"\)/g)];
  // Only the admission prefix, hook dispatch and model dispatch also read the path.
  if (!fixed.length || fixed.length + 3 !== source.match(/\bpathname\b/g)?.length || /req\.url\b/.test(source) ||
      !source.includes('!options.pathname.startsWith("/bridge/")') || !source.includes("isLeasedHookPath(options.pathname)") ||
      !/resolveBridgeRoute\(options\.pathname\);[^]*?req\.method [^\n]* !== "POST"/.test(source)) {
    throw new Error("Check Bridge dispatch");
  }
  return [
    ...fixed.map((m, i) => {
      const path = m[1]!.startsWith('"') ? JSON.parse(m[1]!) : constants.get(m[1]!);
      if (!path) throw new Error("Unrecognized Bridge path " + m[1]);
      checkBridgePermission(path, source.slice(m.index, fixed[i + 1]?.index ?? source.indexOf("const route = resolveBridgeRoute(")));
      return m[2] + " " + path;
    }),
    ...leasedHookPaths().map(path => "POST " + path),
    ...BRIDGE_MODEL_ENDPOINTS.map(({ path }) => "POST " + path.replace("{model}", "{}"))
  ];
}

/** Close over the delegates admitted by name in the Studio walk. Fail on a changed dispatch idiom. */
export function dispatchNames(data: Inventory): string[] {
  const paths = new Set<string>();
  const studio = (name: string) => read("src/studio/" + name + ".ts");
  const decisions = studio("decisionReadRoutes");
  const base = /const base = "([^"]+)";/.exec(decisions)?.[1];
  const routes = /const routes = new Set\(\[([^\]]+)\]\);/.exec(decisions)?.[1];
  const projects = ["projectTraceRoutes", "projectTraceReadPaths", "promptStageEditor", "tracePromptPlayground"].map(studio);
  const projectRoutes = /!\[([A-Z_, ]+)\]\.includes\(url\.pathname\)/.exec(projects[0]!)?.[1];
  const constants = new Map(projects.flatMap(text => [...text.matchAll(/const ([A-Z_]+) = "(\/[^"]+)";/g)]
    .map(match => [match[1]!, match[2]!] as const)));
  const trace = projects[0]!;
  if (!trace.includes("const actor = trackedHuman(req, workspace, adminToken,") || !trace.includes("const actor = principal();") ||
      !trace.includes('if (admission.readOnly() || !current.roles.has("OWNER") || current.userId !== actor.userId)') ||
      !trace.includes('currentOwner();') || !trace.includes('current.roles.has("AGENT")) throw new TraceAccessDenied()')) {
    throw new Error("Check trace projection admission");
  }
  const delegates: Record<string, () => string[]> = {
    "@handleDecisionReadRoute": () => {
      if (!decisions.includes("const payload = requireTrackedLocalHuman(sessionFromRequest({ workspace, req })") ||
          !decisions.includes('const ownerOnly = route === "dataset-revision" || upload') ||
          !decisions.includes('if (ownerOnly && !payload.roles.includes("OWNER"))') || !decisions.includes("const user = admit();")) {
        throw new Error("Check decision read admission");
      }
      if (!base || !routes || !decisions.includes('const method = upload ? "POST" : "GET"') ||
          !decisions.includes('const upload = route === "packet" || route === "comparison"')) throw new Error("Check decision read dispatch");
      return routes.split(",").filter(name => name.trim()).map(name => {
        const value = JSON.parse(name);
        return (["packet", "comparison"].includes(value) ? "POST " : "GET ") + base + value;
      });
    },
    "@handleTraceReviewRoute": () => [...studio("traceReviewRoutes").matchAll(/url\.pathname [!=]== "(\/[^"]+)"/g)]
      .flatMap(m => m[1]!.endsWith("/drafts") ? ["POST " + m[1]] : ["POST " + m[1], "GET " + m[1]]),
    "@handleProjectTraceRoute": () => (projectRoutes ?? "").split(",").map(key => key.trim()).flatMap(key => {
      const path = constants.get(key);
      if (!path) throw new Error("Unknown trace path " + key);
      if (key === "GRANTS") return ["POST " + path];
      return key === "TRACE_PLAYGROUND" || key === "STAGE_EDITOR" ? ["POST " + path, "GET " + path] : ["GET " + path];
    }),
    "@handleStudioEsignRoutes": () => {
      const text = studio("studioEsignRoutes");
      const patterns = new Map([...text.matchAll(/const (\w+_ROUTE) = (\/.+\/);/g)].map(m => [m[1]!, m[2]!]));
      return [...text.matchAll(/ctx\.method === "(\w+)" \? (\w+_ROUTE)\.exec\(ctx\.pathname\)/g)]
        .flatMap(m => routeRegex(patterns.get(m[2]!) ?? "").map(path => m[1] + " " + path));
    },
    "@isOtlpPath": () => {
      const signals = /const SIGNALS: .+ = \{([^}]+)\};/.exec(read("src/watch/otlpReceiver.ts"))?.[1];
      if (!read("src/watch/otlpReceiver.ts").includes('.toUpperCase() !== "POST") return refuse(405,')) throw new Error("Check OTLP dispatch");
      return [...(signals ?? "").matchAll(/"(\/[^"]+)":/g)].map(m => "POST " + m[1]);
    }
  };
  // Redirects to the default workspace have their own access and description assertions.
  for (const name of routeNames({ ...data, routes: data.routes.filter(route => !route.redirect) })) {
    if (name === "* /bridge/*") {
      for (const operation of bridgeNames()) paths.add(operation);
      continue;
    }
    if (!name.includes(" @")) { paths.add(name); continue; }
    const targets = delegates[name.slice(name.indexOf("@"))]?.();
    if (!targets?.length) throw new Error("Check Studio delegate " + name);
    for (const operation of targets) paths.add(operation);
  }
  const delegation = studio("apiDelegation");
  if (!delegation.includes("const trigger = /^\\/api\\/v1\\/triggers\\/") ||
      !delegation.includes('if (params.method !== "POST")') || !delegation.includes('carrier.leaseCarrier !== "x-amc-lease"') ||
      !delegation.includes("triggerWorkflow(trigger[1]!, carrier.leaseToken)")) {
    throw new Error("Review workflow-specific admission");
  }
  paths.add("POST /api/v1/triggers/{}");
  return concreteOperations(paths);
}
