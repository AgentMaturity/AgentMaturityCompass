import { readFileSync } from "node:fs";
import ts from "typescript";
import { routeName, type Route } from "./routeInventory.js";

// Preserve unrestricted dispatch in the access inventory. Only GET is advertised to clients.
export const methodAgnostic = new Set(["/health", "/healthz", "/readyz", "/host/healthz", "/host/readyz", "/host/events"]);

export function methodAgnosticDispatch(routes: Route[]): string[] {
  return [...new Set(routes.filter(r => methodAgnostic.has(r.path) && r.method === "*").map(routeName))].sort();
}

type Check = { condition: string; method: string; comparison: string; rejected: boolean };
function checks(source: string): Check[] {
  const file = ts.createSourceFile("guards.ts", source, ts.ScriptTarget.Latest, true);
  const found: Check[] = [];
  function inspect(node: ts.Node, condition?: string): void {
    if (ts.isIfStatement(node)) {
      inspect(node.expression, node.expression.getText());
      inspect(node.thenStatement);
      if (node.elseStatement) inspect(node.elseStatement);
      return;
    }
    if (condition && ts.isIdentifier(node) && node.text === "method") {
      const target = ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
      const test = target.parent;
      if (!ts.isBinaryExpression(test) || test.left !== target || !ts.isStringLiteral(test.right) ||
          !/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(test.right.text) ||
          !["===", "!=="].includes(test.operatorToken.getText())) throw new Error("Unrecognized method condition " + condition);
      found.push({ condition, comparison: test.getText(), method: test.right.text, rejected: test.operatorToken.getText() === "!==" });
    }
    ts.forEachChild(node, child => inspect(child, condition));
  }
  inspect(file);
  return found;
}

function after(source: string, marker: string): string {
  const parts = source.split(marker);
  if (parts.length !== 2) throw new Error("Check method dispatch after " + marker);
  return parts[1]!;
}

export function incidentMethods(source: string): string[] {
  const guards = checks(after(source, "const incParams = pathParam(pathname, '/api/v1/incidents/:id');"));
  if (!guards.length || guards.some(g => g.rejected || g.condition !== g.comparison)) throw new Error("Check incident method dispatch");
  return guards.map(c => c.method);
}

export function delegatedMethods(): Map<string, string[]> {
  const api = (name: string) => readFileSync("src/api/" + name + "Router.ts", "utf8");
  const result = new Map<string, string[]>();
  const add = (suffix: string, guard?: Check) => {
    if (!guard) throw new Error("Missing method for " + suffix);
    result.set("/api/v1/" + suffix, [guard.method]);
  };
  result.set("/api/v1/incidents/{}", incidentMethods(api("incident")));
  // One line at the top of the handler refuses every other method.
  for (const [path, file, line, method] of [
    ["/api/v1/surfaces", "src/api/surfacesRouter.ts", 'if (method !== "GET" || !agentIdSchema.safeParse(agentId).success || (view !== null && view !== "counts")', "GET"],
    ["/api/v1/surfaces/{}", "src/api/surfacesRouter.ts", 'if (method !== "GET" || !agentIdSchema.safeParse(agentId).success || (view !== null && view !== "counts")', "GET"],
    ["/auth/unlock", "src/auth/lock.ts", 'if (req.method !== "POST" || !LOCK_ROUTES.includes(pathname)) return false;', "POST"],
    ["/auth/own-password", "src/auth/lock.ts", 'if (req.method !== "POST" || !LOCK_ROUTES.includes(pathname)) return false;', "POST"],
    ["/api/v1/leaves", "src/api/leavesRouter.ts", 'if (method !== "GET" || new URL(', "GET"], ["/api/v1/leaves/went", "src/api/leavesRouter.ts", 'if (method !== "GET" || new URL(', "GET"],
    ["/api/v1/setting-changes", "src/api/settingChangesRouter.ts", ' || method !== "GET") return false;', "GET"], ["/api/v1/signing-keys", "src/api/signingKeysRouter.ts", ' || method !== "GET") return false;', "GET"],
    ["/api/v1/days-summary", "src/api/evidenceSummaryRouter.ts", ' || method !== "GET") return false;', "GET"]] as const) {
    if (readFileSync(file, "utf8").split(line).length !== 2) throw new Error("Check the method of " + path);
    result.set(path, [method]);
  }
  const setup = checks(readFileSync("src/studio/firstOwner.ts", "utf8"));
  if (setup.length !== 2 || setup[0]!.rejected || !setup[1]!.rejected) throw new Error("Check first owner dispatch");
  result.set("/auth/first-owner", setup.map(c => c.method));
  function oneGuard(source: string, rejection = true): Check {
    const guards = checks(source);
    if (guards.length !== 1 || guards[0]!.rejected !== rejection) throw new Error("Check delegated method gate");
    return guards[0]!;
  }
  const keyProgram = api("keyProgram"), keyPost = oneGuard(keyProgram, false);
  if (keyPost.condition !== '!(pathname === "/api/v1/key-program" && method === "POST")' ||
      !keyProgram.includes(`if (${keyPost.condition}) return false;`)) throw new Error("Check key program dispatch");
  add("key-program", keyPost);
  add("agents/{}/timeline", oneGuard(api("agentTimeline")));
  const watch = api("watch");
  for (const [name, path] of [["hookHealthMatch", "hooks/{}/health"], ["hookActionMatch", "hook-actions/{}"]] as const) {
    add("watch/" + path, oneGuard(after(watch, "if (" + name + ") {").split("\n  }")[0]!));
  }
  const observe = api("observe");
  const read = oneGuard(observe.split("export async function handleObserveRoute")[0]!, false);
  for (const match of observe.matchAll(/if \(pathname === "(\/api\/v1\/observe\/[^"]+)"\) \{\s*if \(!requireGet\(method, res\)\) return true;/g)) {
    result.set(match[1]!, [read.method]);
  }
  const life = checks(api("lifecycle"));
  if (life.length !== 2 || !life[0]!.condition.endsWith(" && !isTransition") || life[0]!.rejected ||
      !life[1]!.condition.endsWith(" || !isTransition") || !life[1]!.rejected) throw new Error("Check lifecycle methods");
  add("lifecycle/agents/{}", life[0]);
  add("lifecycle/agents/{}/transition", life[1]);
  const tasks = api("nativeTasks");
  const background = /if \(method !== \(background\[2\] \? "(\w+)" : "(\w+)"\)\)/.exec(tasks);
  if (!background) throw new Error("Check background command methods");
  result.set("/api/v1/native-tasks/{}/background", [background[2]!]);
  result.set("/api/v1/native-tasks/{}/background/stop", [background[1]!]);
  const gates = checks(after(tasks, "const action = match[2];"));
  // The actions that only read, each with its own gate; then the task itself, and one gate for the actions that change it.
  const reads = [...tasks.matchAll(/if \(action === "([^"]+)"\) \{\s*if \(method !==/g)].map(match => match[1]!);
  const task = gates[reads.length], change = gates[reads.length + 1];
  if (!reads.length || gates.length !== reads.length + 2 || !gates.slice(0, reads.length).every(gate => gate.rejected) ||
      !task!.condition.startsWith("action === undefined && ") || task!.rejected ||
      !change!.rejected || !change!.condition.endsWith(" || action === undefined")) throw new Error("Check task methods");
  add("native-tasks/{}", task);
  for (const [at, action] of reads.entries()) add("native-tasks/{}/" + action, gates[at]);
  for (const match of after(tasks, change!.condition).matchAll(/action === "([^"]+)"/g)) {
    add("native-tasks/{}/" + match[1], change);
  }
  if (!tasks.includes(": await native.service.verify(actor, taskId, expectedRevision)")) throw new Error("Check task fallback");
  add("native-tasks/{}/verify", change);
  return result;
}
