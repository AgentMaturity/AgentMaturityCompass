// A condition that hands off a prefix does not answer a request itself.
// Keep each one in the guard scan. The documentation scan requires its children.
const groups = [
  "/host/api/auth/", "/api/v1/", "/api/v1/a4/projects/{}/", "/api/v1/a4/projects/{}/releases/",
  ...["tools", "guardrails", "plugins", "bom", "sbom", "badge", "bundle", "compliance", "policy", "waiver", "regulatory"]
    .map(part => "/api/v1/" + part + "/")
];

/** Methods checked in a delegated helper or inside an already matched branch.
 * Every other method comes from the syntax walk. Unknown forms must fail CI. */
const delegated = new Map<string, string[]>([
  ["/auth/first-owner", ["GET", "POST"]], ["/api/v1/incidents/{}", ["GET", "PATCH"]],
  ["/api/v1/lifecycle/agents/{}/transition", ["POST"]],
  ...["/health", "/healthz", "/readyz", "/host/events", "/host/healthz", "/host/readyz",
    "/api/v1/agents/{}/timeline", "/api/v1/lifecycle/agents/{}", "/api/v1/observe/anomalies", "/api/v1/observe/status",
    "/api/v1/observe/timeline", "/api/v1/watch/hooks/{}/health", "/api/v1/watch/hook-actions/{}",
    "/api/v1/native-tasks/{}", "/api/v1/native-tasks/{}/timeline"].map(path => [path, ["GET"]] as [string, string[]]),
  ...["archive", "cancel", "fork", "release", "resume", "steer", "turn", "verify"].map(action =>
    ["/api/v1/native-tasks/{}/" + action, ["POST"]] as [string, string[]])
]);

export function concreteOperations(names: Set<string>): string[] {
  const operations = new Set([...names].filter(name => !name.includes("*")));
  const keyed = new Set(["GET /api/v1/crypto/receipts-chain/*", "GET /api/v1/vault/secret/*"]);
  const market = "/api/v1/marketplace/packs/{}/";
  for (const name of names) {
    if (!name.includes("*")) continue;
    const path = name.split(" ")[1]!;
    if (keyed.has(name)) {
      operations.add(name.slice(0, -1) + "{}");
    } else if (name === "* /console/*") {
      // Static files use the shell's access path. The snapshot is authenticated separately.
      for (const page of ["", "/", "/dashboard", "/dashboard.html", "/score"]) operations.add("GET /console" + page);
    } else if (["GET " + market + "*", "* " + market + "*", "* " + market, "* " + market + "ratings"].includes(name)) {
      if (!names.has("GET " + market + "*") || !names.has("* " + market) || !names.has("* " + market + "ratings")) {
        throw new Error("Check marketplace dispatch");
      }
      for (const item of [market.slice(0, -1), market, market + "ratings"]) operations.add("GET " + item);
    } else if (name.startsWith("* ") && delegated.has(path)) {
      for (const method of delegated.get(path)!) operations.add(method + " " + path);
    } else if (name.startsWith("* ") && groups.some(group => path === group + "*")) {
      if (![...operations].some(op => op.split(" ")[1]!.startsWith(path.slice(0, -1)))) throw new Error("Empty route group " + name);
    } else if (!name.startsWith("* ") || ![...operations].some(op => op.endsWith(" " + path))) {
      // A route regex with a separate method check is also found at its declaration.
      throw new Error("Unclassified route or method " + name);
    }
  }
  return [...operations].sort();
}
