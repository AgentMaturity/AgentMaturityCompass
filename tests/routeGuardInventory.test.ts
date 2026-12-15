import { describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import YAML from "yaml";
import { API_ROUTE_REGISTRY, PUBLIC_API_V1_PATHS, isPublicApiRoute, matchApiRoute } from "../src/api/index.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { scanDispatch, compareDescriptions, compareAccess, describedRoutes, publicInventory, routeName, routeNames } from "./helpers/routeInventory.js";
import { incidentMethods, methodAgnosticDispatch } from "./helpers/delegatedMethods.js";
import { concreteOperations } from "./helpers/routeOperations.js";
import { bridgeNames, requestInventory, dispatchNames, reviewedAccess, publicPaths, publicPrefixes } from "./helpers/routeSources.js";

const routeList = "tests/fixtures/undocumentedRoutes.txt";
const entries = (text: string) => text.split(/\r?\n/).filter(Boolean);
function addedExceptions(current: string[], prior: string[]) {
  const allowed = new Set(prior);
  return current.filter(route => !allowed.has(route));
}

function previousEntries(): string[] | undefined {
  // The CI checkout has full history. A source archive can still run the shape and documentation checks.
  const base = process.env.AMC_ROUTE_BASE;
  if (base && !/^[a-f0-9]{40}$/.test(base)) throw new Error("AMC_ROUTE_BASE must be a commit SHA");
  if ((!base && !existsSync(".git")) || base === "0".repeat(40)) return undefined;
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
  const parent = base ? git("merge-base", "HEAD", base).trim() : "HEAD";
  // One-time introduction, as in the existing source quality baseline.
  if (!git("ls-tree", "--name-only", parent, "--", routeList).trim()) return undefined;
  return entries(git("show", parent + ":" + routeList));
}

describe("request inventory", () => {
  const scan = (body: string) => scanDispatch("studio", "example.ts", `
    function dispatch(pathname: string, method: string) {
      const auth = authenticate(req, workspace, token);
      if (!auth) return;
      ${body}
    }`);
  test("copies literal Studio role lists from the same direct denial that protects a handler", () => {
    const route = scan(`if (pathname === "/report" && method === "POST") {
      if (!requireRouteRoles(["AUDITOR", "OWNER"])) return;
      handler();
    }`).routes[0]!;
    expect(route.guardedRoles).toEqual(["AUDITOR", "OWNER"]);
    const nested = scan(`if (pathname === "/report" && method === "POST") {
      another(() => { if (!requireRouteRoles(["OWNER"])) return; });
      handler();
    }`).routes[0]!;
    expect(nested.guardedRoles).toBeUndefined();
  });

  test("finds new dispatches even when the number of guard calls stays constant", () => {
    const result = scan(`if (pathname === "/fresh" && method === "PUT") { handler(); return; }`);
    expect(compareAccess(result, {})).toEqual([expect.stringContaining("PUT /fresh")]);
    expect(scan(`if (unknownMatch(pathname)) { handler(); }`).problems).toEqual([expect.stringContaining("unknownMatch")]);
    const before = scanDispatch("studio", "early.ts", `function dispatch(pathname: string) {
      if (pathname === "/early") return; const auth = authenticate(req); if (!auth) return;
    }`);
    expect(compareAccess(before, {})).toEqual([expect.stringContaining("/early")]);
    const host = scanDispatch("host", "host.ts", `if (pathname === "/host/api/sample") return;`);
    expect(compareAccess(host, {})).toEqual([expect.stringContaining("/host/api/sample")]);
    const events = scanDispatch("host", "host.ts", 'if (pathname === "/host/events") { sendStream(); return; }');
    expect(compareAccess(events, {})).toEqual([expect.stringContaining("/host/events")]);
  });

  test("requires an effective guard in the route block and tracks removed exceptions", () => {
    for (const body of [
      "requireRouteRoles(['OWNER']); run();",
      "if (debug) { if (!requireRouteRoles(['OWNER'])) return; } run();",
      "if (!requireRouteRoles(['OWNER'])) warn(); run();",
      "if (requireRouteRoles(['OWNER'])) warn(); run();",
      "if (!requireRouteRoles(['OWNER']) && debug) return; run();",
      "if (!authLimiter()) return; run();",
      "if (true) return; if (!requireRouteRoles(['OWNER'])) return;"
    ]) {
      const result = scan('if (pathname === "/unchecked") { ' + body + " }");
      expect(compareAccess(result, {}), body).toEqual([expect.stringContaining("/unchecked")]);
    }
    const reviewed = { "after * /reviewed": "The handler binds the caller" };
    expect(compareAccess(scan('if (pathname === "/reviewed") run();'), reviewed)).toEqual([]);
    expect(compareAccess(scan('if (pathname === "/reviewed") { if (!requireRouteRoles([])) return; run(); }'), reviewed))
      .toEqual(["Remove unused access exception after * /reviewed"]);
    expect(compareAccess(scan(""), reviewed)).toHaveLength(1);
    expect(compareAccess(scanDispatch("host", "host.ts",
      'if (pathname === "/host/api/example") { requireHostAccess(req, dir); run(); }'), {})).toHaveLength(1);
  });

  test("detects indirect route checks, dynamic shapes and unchecked conditions", () => {
    for (const code of [
      'const match = pathname.match(/^\\/hidden$/); if (Boolean(match)) run();',
      'const match = pathname.match(/^\\/hidden$/); const hit = match; if (unknown(hit)) run();',
      'const ok = debug ? pathname === "/hidden" : false; if (ok) run();',
      'const path = pathname; if (path === "/hidden") run();',
      'const match = pathname.match(/^\\/hidden$/); if (match?.[0]) run();',
      'if (pathname === dynamicPath()) run();',
      'if (pathname == "/hidden") run();'
    ]) expect(compareAccess(scan(code), {}), code).not.toEqual([]);
  });

  test("keeps method and path together across branches, variables, patterns, families and lists", () => {
    const result = scan(`
      if ((pathname === "/one" || pathname === "/two") && method === "POST") { if (!requireRouteRoles(["OWNER"])) return; run(); }
      const check = pathname.match(/^\\/checks\\/([^/]+)$/);
      if (check && method === "GET") { if (!requireRouteRoles(["OWNER"])) return; run(); }
      if (pathname.startsWith("/export/")) { if (!requireRouteRoles(["OWNER"])) return; run(); }
      if (["GET /cli/index", "POST /cli/check"].includes(method + " " + pathname)) { if (!requireRouteRoles(["OWNER"])) return; run(); }
    `);
    expect(compareAccess(result, {})).toEqual([]);
    expect(routeNames(result)).toEqual(["* /export/*", "GET /checks/{}", "GET /cli/index", "POST /cli/check", "POST /one", "POST /two"]);
  });

  test("will not trade a resolved omission for a new one", () => {
    expect(addedExceptions(["GET /keep", "POST /new"], ["GET /old", "GET /keep"])).toEqual(["POST /new"]);
    expect(addedExceptions(["GET /keep"], ["GET /old", "GET /keep"])).toEqual([]);
  });

  test("refuses new omissions, a method change and resolved or deleted exceptions", () => {
    const inventory = ["GET /one", "PUT /two", "* /three", "GET /known"];
    const documented = ["GET /one", "GET /two", "POST /three"];
    expect(compareDescriptions(inventory, documented, ["GET /known", "GET /old", "GET /one"])).toEqual({
      missing: ["PUT /two"], stale: ["GET /old", "GET /one"]
    });
  });
});

describe("Studio, hosted workspaces and the versioned API", () => {
  const inventory = requestInventory();
  const routes = dispatchNames(inventory);
  const expected = { paths: publicPaths, prefixes: publicPrefixes };

  test("agrees with the Studio roles checked at every documented literal guard", () => {
    const paths = generateFullOpenApiSpec().paths;
    const byName = new Map(Object.entries(paths).flatMap(([template, methods]) =>
      Object.entries(methods).map(([verb, op]) => [
        verb.toUpperCase() + " " + template.replace(/\{[^}]+\}/g, "{}"), (op as OpenApiOperation)["x-amc-roles"]
      ] as const)));
    const roles = inventory.routes.filter(r => r.guardedRoles && r.method !== "*" && !r.path.startsWith("/api/v1/"));
    expect(roles.length).toBeGreaterThanOrEqual(200);
    const missing = new Set(entries(readFileSync(routeList, "utf8")));
    for (const row of roles) {
      const name = routeName(row);
      if (missing.has(name)) continue;
      expect(byName.get(name)?.slice().sort(), name + " at " + row.where).toEqual(row.guardedRoles!.slice().sort());
    }
  });

  test("keeps a guard or a reason for every Studio and host route", () => {
    expect(compareAccess(inventory, reviewedAccess)).toEqual([]);
    expect(routes).toEqual(expect.arrayContaining([
      "GET /bridge/health", "POST /bridge/lease/verify", "POST /bridge/hooks/acs/v0.1", "POST /bridge/hooks/codex/v1",
      "POST /bridge/hooks/aep/0.1/events", "POST /bridge/gemini/v1beta/models/{}:generateContent", "POST /bridge/openai/v1/batches",
      "GET /host/events", "GET /host/healthz", "GET /host/readyz",
      "GET /api/v1/health", "POST /api/v1/runtime/kill-switch/release", "GET /api/v1/incidents/{}/clocks",
      "POST /api/v1/incidents/{}/oversight", "POST /api/v1/a4/projects/{}/stages/assemble/connect",
      "POST /api/v1/a4/projects/{}/releases/{}/rollback", "POST /approvals/requests/{}/decide",
      "GET /api/v1/decision-reads/annotations", "GET /api/v1/trace-projections/spans", "POST /trace-reviews/drafts"
    ]));
    expect(routes).not.toContain("* /bridge/*");
    expect(routes).not.toContain("GET /api/v1/a4/projects/{}/releases/{}/rollback");
  });

  test("refuses new Bridge dispatch forms and fixed routes without a checked lease", () => {
    const source = readFileSync("src/bridge/bridgeServer.ts", "utf8");
    const existing = 'if (options.pathname === "/bridge/evidence") {';
    const insert = (branch: string) => source.replace(existing, branch + "\n  " + existing);
    expect(bridgeNames(source)).toContain("POST /bridge/evidence");
    expect(() => bridgeNames(insert('if (options.pathname.startsWith("/bridge/new/")) return true;')))
      .toThrow(/Bridge dispatch/);
    expect(() => bridgeNames(insert(`if (options.pathname === "/bridge/new") {
      if ((options.req.method ?? "POST").toUpperCase() !== "POST") return true;
      return true;
    }`))).toThrow(/Bridge permission/);
    expect(() => bridgeNames(source.replace('requiredScope: "hook:control"', 'requiredScope: "hook:observe"')))
      .toThrow(/Bridge permission/);
  });

  test("checks explicit methods even when a path is shared, delegated or nested under a prefix", () => {
    expect(routes.filter(n => n.includes("*") || n.includes("@"))).toEqual([]);
    expect(routes).toEqual(expect.arrayContaining([
      "GET /console", "GET /console/", "GET /console/snapshot", "GET /health", "GET /healthz", "GET /host/events",
      "GET /auth/first-owner", "POST /auth/first-owner", "POST /v1/logs", "POST /v1/metrics", "POST /v1/traces",
      "GET /api/v1/marketplace/packs/{}", "GET /api/v1/marketplace/packs/{}/",
      "GET /api/v1/marketplace/packs/{}/ratings", "POST /api/v1/marketplace/packs/{}/ratings",
      "GET /api/v1/crypto/receipts-chain/{}", "GET /api/v1/vault/secret/{}",
      "GET /api/v1/lifecycle/agents/{}", "POST /api/v1/lifecycle/agents/{}/transition",
      "GET /api/v1/incidents/{}", "PATCH /api/v1/incidents/{}", "GET /api/v1/native-tasks/{}/timeline",
      "POST /api/v1/native-tasks/{}/turn", "GET /api/v1/agents/{}/timeline", "GET /api/v1/observe/timeline"
    ]));
    expect(routes).toContain("POST /api/v1/triggers/{}");
    expect(() => concreteOperations(new Set(["* /new/*", "GET /new/nested"]))).toThrow(/Unclassified/);
    expect(() => concreteOperations(new Set(["GET /api/v1/vault/*"]))).toThrow(/Unclassified/);
    expect(() => concreteOperations(new Set(["* /api/v1/tools/*"]))).toThrow(/Empty route group/);
    const only = routes.filter(n => n.endsWith(" /api/v1/incidents/{}"));
    const drift = compareDescriptions(only, ["GET /api/v1/incidents/{}"], []);
    expect(drift.missing).toEqual(["PATCH /api/v1/incidents/{}"]);
  });

  test("requires a declared method and a role even on API paths with a separate dispatch", () => {
    const patch = "PATCH /api/v1/incidents/{}";
    const check = (path: string, verb: string) => verb === "PATCH" ? { roles: [] } : resolveApiRolePolicy(path, verb);
    expect(missingPermissions([patch], check)).toEqual([patch]);
    expect(matchApiRoute("/api/v1/incidents/example")!.methods).toContain("PATCH");
  });

  test("distinguishes method-agnostic dispatch from a supported GET", () => {
    expect(methodAgnosticDispatch(inventory.routes)).toEqual([
      "* /health", "* /healthz", "* /host/events", "* /host/healthz", "* /host/readyz", "* /readyz"
    ]);
  });

  test("derives methods after matching an incident ID and refuses unknown guards", () => {
    const source = readFileSync("src/api/incidentRouter.ts", "utf8");
    const branch = "if (method === 'PATCH')";
    const more = source.replace(branch, "if (method === 'DELETE') return true;\n  " + branch);
    expect(incidentMethods(more)).toEqual(["GET", "DELETE", "PATCH"]);
    expect(() => incidentMethods(source.replace(branch, "if (allowed(method))"))).toThrow(/method/i);
  });

  test("accounts separately for redirects to the default workspace", () => {
    const redirects = inventory.routes.filter(route => route.redirect).map(routeName).sort();
    expect(redirects).toEqual(["* /api", "* /api/*", "* /console/*", "* /events/*"]);
    const site = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
    expect(site.info.description).toContain("/api and the /api/, /console and /events/ prefixes redirect to the configured workspace with HTTP 307");
  });

  test("pins exact public paths and whole public families, including their boundary", () => {
    const current = [...PUBLIC_API_V1_PATHS];
    expect(publicInventory(current, API_ROUTE_REGISTRY)).toEqual(expected);
    expect(publicInventory([...current, "/api/v1/new"], API_ROUTE_REGISTRY)).not.toEqual(expected);
    expect(publicInventory(current, [...API_ROUTE_REGISTRY, { auth: "public", prefixes: ["/api/v1/new"] }])).not.toEqual(expected);
    for (const path of [...current, ...API_ROUTE_REGISTRY.flatMap(r => r.prefixes)]) {
      for (const candidate of [path, path + "/example", path + "-other"]) {
        expect(isPublicApiRoute(candidate), candidate).toBe(publicPaths.includes(candidate) ||
          publicPrefixes.some(prefix => candidate === prefix || candidate.startsWith(prefix + "/")));
      }
    }
  });

  function missingPermissions(operations: string[], resolve: (path: string, method: string) => { roles: readonly string[] }) {
    return operations.filter(name => {
      const [verb, raw] = name.split(" ");
      const path = raw!.replaceAll("{}", "example");
      return !isPublicApiRoute(path) && resolve(path, verb!).roles.length === 0;
    });
  }

  test("visits every registered family and resolves roles on each protected method", () => {
    const covered = new Set<string>();
    // Trace grants, decision reads and workflow leases are admitted before the API registry.
    const operations = concreteOperations(new Set(inventory.routes.filter(r => r.access === "api").map(routeName)));
    const separate = routes.filter(name => name.includes(" /api/v1/") && !operations.includes(name));
    expect(separate.length).toBe(12);
    expect(separate.filter(name => !/^\w+ \/api\/v1\/(decision-reads|trace-projections|triggers)\//.test(name))).toEqual([]);
    expect(missingPermissions(operations, resolveApiRolePolicy)).toEqual([]);
    for (const name of operations) {
      const [verb, path] = name.split(" ");
      const definition = matchApiRoute(path!.replaceAll("{}", "example"));
      expect(definition, name).toBeDefined();
      covered.add(definition!.id);
      expect(definition!.methods, name).toContain(verb);
    }
    expect([...covered].sort()).toEqual(API_ROUTE_REGISTRY.map(route => route.id).sort());
  });

  test("normalizes path parameters and honors operation and path server overrides", () => {
    const doc = {
      servers: [{ url: "https://example.invalid/api/" }],
      paths: {
        "/v1/items/{item}": { get: {}, post: { servers: [{ url: "/" }] } },
        "/other/:id": { servers: [{ url: "/" }], get: {} },
        "/gate/{kind}": { post: { parameters: [{ in: "path", name: "kind", schema: { enum: ["direction"] } }] } }
      }
    };
    expect(describedRoutes(doc)).toEqual(["GET /api/v1/items/{}", "GET /other/{}", "POST /api/gate/direction", "POST /api/gate/{}", "POST /v1/items/{}"]);
    // No server means the literal path. The host's workspace rewrite never documents the standalone listener.
    expect(describedRoutes({ paths: {
      "/api/agents": { get: {} }, "/api/leases/issue": { post: {} }, "/api/v1/test": { get: {} }, "/v1/other": { post: {} }
    } })).toEqual(["GET /api/agents", "GET /api/v1/test", "POST /api/leases/issue", "POST /v1/other"]);
  });

  test("requires a matching OpenAPI path or a current, shrinking exception", () => {
    const recorded = entries(readFileSync(routeList, "utf8"));
    const prior = previousEntries();
    if (prior) expect(addedExceptions(recorded, prior), "New operations must be documented").toEqual([]);
    const documented = [
      ...describedRoutes(YAML.parse(readFileSync("website/openapi.yaml", "utf8"))),
      ...describedRoutes(generateFullOpenApiSpec())
    ];
    const { missing, stale } = compareDescriptions(routes, documented, recorded);
    expect(missing, "Document these operations. * means only the path is known.").toEqual([]);
    expect(stale, "Remove these documented or retired operations from undocumentedRoutes.txt").toEqual([]);
    expect(recorded).toEqual([...new Set(recorded)].sort());
    expect(recorded.length).toBeLessThanOrEqual(184);
  });
});
