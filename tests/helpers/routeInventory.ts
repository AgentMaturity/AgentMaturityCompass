import { readFileSync } from "node:fs";
import ts from "typescript";
import { OWNER_FOR_PEOPLE_PATHS, SIGNATURE_NAME_PATH } from "../../src/studio/nativeAdmission.js";
import { USER_ROLES } from "../../src/auth/roles.js";
import { CLI_BRIDGE_ROLES } from "../../src/studio/cliBridge.js";
import { defaultGatewayConfig } from "../../src/gateway/config.js";
import { resolveListenPolicy } from "../../src/studio/listenPolicy.js";

export type Surface = "studio" | "host" | "api";
type Access = "before" | "after" | "host" | "guarded" | "api";
export type Route = { path: string; method: string; where: string; access: Access; checks: string[]; guardedRoles?: string[]; redirect?: boolean };
export type Inventory = { routes: Route[]; problems: string[] };
export type Exceptions = Readonly<Record<string, string>>;

export function routeName({ path, method }: Route) {
  return method + " " + path;
}

export function routeNames(data: Inventory) {
  return [...new Set(data.routes.map(routeName))].sort();
}

export function compareAccess(data: Inventory, exceptions: Exceptions): string[] {
  const used = new Set<string>();
  const problems = [...data.problems];
  for (const route of data.routes) {
    const { access, where } = route;
    const name = routeName(route);
    if (access === "guarded" || access === "api") continue;
    const key = `${access} ${name}`;
    if (Object.hasOwn(exceptions, key) && exceptions[key]?.trim() && !used.has(key)) used.add(key);
    else problems.push(`${where} has no reviewed access check for ${key}`);
  }
  for (const key of Object.keys(exceptions)) if (!used.has(key)) problems.push("Remove unused access exception " + key);
  return problems;
}

export function missingDescriptions(inventory: string[], documented: string[]) {
  const methods = new Set(documented);
  const paths = new Set(documented.map(name => name.slice(name.indexOf(" ") + 1)));
  const uncovered = new Set(inventory.filter(name => name.startsWith("* ") ? !paths.has(name.slice(2)) : !methods.has(name)));
  return [...uncovered];
}

type Pattern = { path?: string; method?: string; suffix?: string };
const K = ts.SyntaxKind;
const verbs = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
const methodName = /^(?:req\.|route\.)?method$/;
const pathShape = (path: string) => path.replace(/(?<=\/):[\w-]+|\{[^/{}]+\}/g, "{}");

/** Expand the route regex vocabulary only. A new form must be taught here before it can pass CI. */
export function routeRegex(text: string): string[] {
  if (text.endsWith("(?:\\/|$)/") || text.endsWith("(\\/|$)/")) {
    const prefix = text.slice(0, text.lastIndexOf("("));
    return routeRegex(prefix + "$/").map(path => path + "/*");
  }
  if (!text.startsWith("/^") || !text.endsWith("$/")) throw new Error("unrecognized route pattern " + text);
  const shape = text.slice(2, -2).replaceAll("\\/", "/").replaceAll("\\.", ".")
    .replace(/\[\^\/\]\+\??/g, "{}")
    .replace(/(?:a4\w+_|apprreq_|\[1-9\])?\[[\w.-]+\](?:\+|\{\d+(?:,\d+)?\})/g, "{}")
    .replaceAll("(.+?)", "{}")
    .replaceAll("({})", "{}").replaceAll(".*", "*");
  function expand(value: string): string[] {
    const group = /\((?:\?:)?([^()]+)\)(\?)?/.exec(value);
    if (!group) {
      if (!/^\/[a-zA-Z0-9_./{}*-]+$/.test(value)) throw new Error("unrecognized route pattern " + text);
      return [value];
    }
    const choices = group[1]!.split("|");
    if (group[2]) choices.push("");
    return choices.flatMap(choice => expand(value.replace(group[0], choice)));
  }
  return expand(shape);
}

type Bindings = Map<string, ts.Expression>;
type Scope = { roots: Record<string, string>; method?: string };
type Context = Scope & { values: Bindings; surface: Surface };

function unwrap(expr: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(expr) || ts.isAwaitExpression(expr) || ts.isAsExpression(expr)) return unwrap(expr.expression);
  return expr;
}

function literal(expr: ts.Expression, values: Bindings, depth = 0): string {
  if (depth > 5) throw new Error("cyclic route binding");
  const node = unwrap(expr);
  if (ts.isStringLiteralLike(node) || ts.isRegularExpressionLiteral(node)) return node.text;
  if (ts.isIdentifier(node) && node.text === "SIGNATURE_NAME_PATH" && !values.has(node.text)) return SIGNATURE_NAME_PATH;
  if (ts.isIdentifier(node) && values.has(node.text)) return literal(values.get(node.text)!, values, depth + 1);
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map(span => literal(span.expression, values, depth + 1) + span.literal.text).join("");
  }
  throw new Error("unrecognized route value " + node.getText().slice(0, 90));
}

function hasPath(expr: ts.Node, ctx: Context): boolean {
  if (ts.isIdentifier(expr)) return Object.hasOwn(ctx.roots, expr.text);
  if (ts.isPropertyAccessExpression(expr)) return Object.hasOwn(ctx.roots, expr.getText()) || hasPath(expr.expression, ctx);
  return ts.forEachChild(expr, child => hasPath(child, ctx) || undefined) === true;
}

/** A matcher can be hidden behind a guard expression or a local alias. */
function usesMatcher(expr: ts.Node, ctx: Context, seen = new Set<string>()): boolean {
  if (ts.isIdentifier(expr)) {
    const bound = ctx.values.get(expr.text);
    if (!bound || seen.has(expr.text)) return false;
    seen.add(expr.text);
    const value = unwrap(bound);
    if (ts.isCallExpression(value) && hasPath(value, ctx) &&
        /(?:\.match|\.exec|\.test|\.startsWith|pathParam)$/.test(value.expression.getText())) return true;
    return ts.isIdentifier(value) && usesMatcher(value, ctx, seen);
  }
  return ts.forEachChild(expr, child => usesMatcher(child, ctx, seen) || undefined) === true;
}

function includesRoutes(expr: ts.CallExpression): Pattern[] {
  if (expr.getText() === "OWNER_FOR_PEOPLE_PATHS.includes(pathname)") return OWNER_FOR_PEOPLE_PATHS.map(path => ({ path }));
  if (!ts.isPropertyAccessExpression(expr.expression) || !ts.isArrayLiteralExpression(expr.expression.expression)) {
    throw new Error("unrecognized dispatch list");
  }
  const input = expr.arguments[0]?.getText();
  if (input === "pathname" && expr.arguments.length === 1) return expr.expression.expression.elements.map(value => {
    if (!ts.isStringLiteral(value) || !value.text.startsWith("/")) throw new Error("unrecognized dispatch path");
    return { path: value.text };
  });
  if (input !== "`\${method} \${pathname}`" && input !== 'method + " " + pathname') throw new Error("unrecognized route list selector");
  return expr.expression.expression.elements.map(value => {
    const entry = ts.isStringLiteral(value) && /^([A-Z]+) (\/.+)$/.exec(value.text);
    if (!entry || !verbs.test(entry[1]!)) throw new Error("unrecognized dispatch entry");
    return { method: entry[1]!, path: entry[2]! };
  });
}

function callPaths(call: ts.CallExpression, ctx: Context): Pattern[] | undefined {
  const { expression, arguments: args } = call;
  const arg = args[0]?.getText();
  if (ts.isIdentifier(expression)) {
    if (expression.text === "pathParam" && arg === "pathname") return [{ path: literal(args[1]!, ctx.values) }];
    if (expression.text === "isOtlpPath" && arg === "pathname") return [{ path: "@isOtlpPath" }];
    if (["isHostModeRefusedPath", "isNativeApprovalMutationPath", "serveConsolePath", "serveHostConsole",
        "handleStudioApiDelegation", "handleBridgeRequest", "handleA4StageRoute", "handleA4ReleaseRoute",
        "handleAssembleRoute", "handleMechanicRoute", "handleAdaptRoute",
        "projectRead", "projectMutation", "consoleMonitoringRoute", "consoleValidationRoute"].includes(expression.text)) return [];
    if (/^handle\w+Route(s)?$/.test(expression.text) && ctx.surface === "studio") return [{ path: "@" + expression.text }];
    return;
  }
  if (!ts.isPropertyAccessExpression(expression)) return;
  const property = expression.name.text, receiver = expression.expression;
  const sliced = ts.isCallExpression(receiver) && receiver.expression.getText() === "pathname.slice" &&
    receiver.arguments[0]?.getText() === "prefix.length";
  const root = sliced ? literal(ctx.values.get("prefix")!, ctx.values) : ctx.roots[receiver.getText()];
  if (property === "includes" && hasPath(call, ctx)) return includesRoutes(call);
  if (root !== undefined) {
    if (ctx.surface === "host" && property === "startsWith" && arg === "identityConfig.identity.scim.basePath") return [];
    if (property === "startsWith") return [{ path: root + literal(args[0]!, ctx.values).replace(/\/$/, "") + "/*" }];
    if (property === "endsWith") return [{ suffix: literal(args[0]!, ctx.values) }];
    if (property === "match") return routeRegex(literal(args[0]!, ctx.values)).map(path => ({ path: root + path }));
  }
  if ((property === "exec" || property === "test") && arg && Object.hasOwn(ctx.roots, arg)) {
    return routeRegex(literal(receiver, ctx.values)).map(path => ({ path: ctx.roots[arg] + path }));
  }
}

function intersect(first: Pattern[], second: Pattern[]): Pattern[] {
  if (!first.length) return second;
  if (!second.length) return first;
  return first.flatMap(left => second.map(right => {
    if (left.path && right.path) throw new Error("unrecognized conjunction of two routes");
    return { ...left, ...right };
  }));
}

function patterns(expression: ts.Expression, ctx: Context, seen = new Set<string>()): Pattern[] {
  const node = unwrap(expression);
  if (ctx.surface === "api") {
    if (node.getText() === 'new URL(req.url ?? pathname, "http://amc.invalid").search !== ""') return [];
    if (ts.isPropertyAccessExpression(node) && node.questionDotToken && ts.isCallExpression(node.expression) &&
        node.expression.expression.getText() === "pathParam") return patterns(node.expression, ctx, seen);
    if (node.getText() === "pathname === ROOT ? null : pathname.slice(ROOT.length + 1)") {
      const root = literal(ctx.values.get("ROOT")!, ctx.values);
      return [{ path: root }, { path: root + "/{}" }];
    }
  }
  if (ts.isIdentifier(node)) {
    if (Object.hasOwn(ctx.roots, node.text)) return [];
    const binding = ctx.values.get(node.text);
    if (binding && ts.isBinaryExpression(binding) && binding.left.getText() === "pathname" && node.text === "check" &&
        binding.right.getText() === '"/auth/owner-check"') return [];
    // A second refusal on the A4 part of the computer list does not register an A4 handler.
    if (ctx.surface === "studio" && node.text === "accountOnly" && binding?.getText() === 'pathname.startsWith("/api/v1/a4/")') return [];
    if (ctx.surface === "studio" && node.text === "locked" && binding?.getText() ===
        'secretEquals(req.headers["x-amc-admin-token"], options.token) ? null : await lockedAnswer(options.workspace, req, pathname)') return [];
    if (node.text === "refusal" && binding && ts.isConditionalExpression(binding) &&
        binding.condition.getText() === 'pathname === "/cli/batch"' && binding.whenTrue.getText() === "cliBatchRefusal(parsed, access)" &&
        binding.whenFalse.getText() === "cliExecRefusal(parsed, access)") return [];
    if (!binding || seen.has(node.text) || (!hasPath(binding, ctx) && !usesMatcher(binding, ctx))) return [];
    return patterns(binding, ctx, new Set([...seen, node.text]));
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === K.ExclamationToken) {
    // A router refusing other families does not add a handler.
    if (ctx.surface === "studio" && node.operand.getText() === "isThisComputerRoute(pathname, method, req.url)") return [];
    if (ctx.surface === "studio" && node.operand.getText() === "recoveryRoute(pathname, method)") return [];
    // placeRoute splits the two POST handlers already matched by its caller.
    if (ctx.surface === "api" && node.operand.getText() === 'pathname.endsWith("/sign")' &&
        node.getSourceFile().fileName === "src/api/mcpServerStepsRouter.ts" &&
        node.getSourceFile().text.includes('if ((pathname === "/api/v1/mcp/servers/place" || pathname === "/api/v1/mcp/servers/place/sign") && method === "POST")')) return [];
    if (ctx.surface === "api" && ts.isParenthesizedExpression(node.operand) && ts.isIfStatement(node.parent)
        && node.parent.thenStatement.getText() === "return false;") return patterns(node.operand, ctx, seen);
    if (ts.isIdentifier(node.operand) && Object.hasOwn(ctx.roots, node.operand.text)) return [];
    if (ts.isCallExpression(node.operand) && node.operand.expression.getText().endsWith(".startsWith")) return [];
    if (!hasPath(node, ctx)) return [];
  }
  if (ts.isBinaryExpression(node)) {
    const { left, right, operatorToken } = node;
    if (operatorToken.kind === K.BarBarToken) return [...patterns(left, ctx, seen), ...patterns(right, ctx, seen)];
    if (operatorToken.kind === K.AmpersandAmpersandToken) return intersect(patterns(left, ctx, seen), patterns(right, ctx, seen));
    if (operatorToken.kind === K.ExclamationEqualsEqualsToken && Object.hasOwn(ctx.roots, left.getText())) return [];
    if (operatorToken.kind === K.ExclamationEqualsEqualsToken && right.kind === K.NullKeyword) return patterns(left, ctx, seen);
    if (operatorToken.kind === K.EqualsEqualsEqualsToken) {
      for (const [key, value] of [[left, right], [right, left]] as const) {
        const name = unwrap(key).getText();
        if (methodName.test(name)) {
          if (value.getText() === "CLOCK_ACTION_METHODS[clockParams.action]") return [];
          const method = literal(value, ctx.values);
          if (!verbs.test(method)) throw new Error("unknown method " + method);
          return [{ method }];
        }
        if (Object.hasOwn(ctx.roots, name)) return [{ path: ctx.roots[name] + literal(value, ctx.values) }];
      }
    }
  }
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const binding = ctx.values.get(node.expression.text);
    if (binding && ts.isCallExpression(binding) && hasPath(binding, ctx) && binding.expression.getText() === "pathname.match") {
      return patterns(node.expression, ctx, seen);
    }
  }
  if (ts.isCallExpression(node)) {
    const found = callPaths(node, ctx);
    if (found) return found;
  }
  // Versioned handlers also inventory the matcher at its declaration. Later checks on captured
  // parameters (e.g. a gate ID) refine the same route. Unknown selectors still need classification.
  if (hasPath(node, ctx) || ((ctx.surface !== "api" || ts.isCallExpression(node)) && usesMatcher(node, ctx))) {
    throw new Error("unclassified " + node.getText().slice(0, 100));
  }
  return [];
}

function stops(statement: ts.Statement): boolean {
  if (ts.isBlock(statement)) {
    const end = statement.statements.at(-1);
    return end !== undefined && stops(end);
  }
  return ts.isReturnStatement(statement) || ts.isThrowStatement(statement);
}

/** Match the imported value only. A local declaration, assignment or parameter with this
 * name makes the binding ambiguous, even if the expected import still appears. */
function usesCliRoleImport(source: ts.SourceFile): boolean {
  if (source.fileName !== "src/studio/studioServer.ts") return false;
  let imported = false, ambiguous = false;
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === "CLI_BRIDGE_ROLES") {
      const parent = node.parent;
      if (ts.isImportSpecifier(parent) && !parent.propertyName && !parent.isTypeOnly) {
        const declaration = parent.parent.parent.parent;
        imported = !parent.parent.parent.isTypeOnly && ts.isImportDeclaration(declaration) &&
          ts.isStringLiteral(declaration.moduleSpecifier) && declaration.moduleSpecifier.text === "./cliBridge.js";
      } else if (!ts.isSpreadElement(parent)) ambiguous = true;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imported && !ambiguous;
}

/** Resolve only a literal, the route's fresh const, or Studio's reviewed CLI import. */
function guardRoleList(call: ts.CallExpression, previous?: ts.Statement): string[] {
  let list: ts.Expression | undefined = call.arguments[0];
  const invalid = () => new Error("Empty or unresolved Studio roles in " + call.getText());
  if (!list) throw invalid();
  if (call.expression.getText() === "requireRoles") {
    if (!ts.isObjectLiteralExpression(list) || list.properties.some(p => ts.isSpreadAssignment(p) || ts.isComputedPropertyName(p.name))) throw invalid();
    const entries = list.properties.filter(p => p.name?.getText() === "roles");
    const field = entries[0];
    if (entries.length !== 1 || !field) throw invalid();
    if (ts.isPropertyAssignment(field)) list = field.initializer;
    else if (ts.isShorthandPropertyAssignment(field)) list = field.name;
    else throw invalid();
  }
  if (ts.isIdentifier(list) && previous && ts.isVariableStatement(previous) &&
      (previous.declarationList.flags & ts.NodeFlags.Const) !== 0) {
    const [decl] = previous.declarationList.declarations;
    if (decl?.name.getText() === list.text && previous.declarationList.declarations.length === 1) list = decl.initializer;
  }
  if (!list || !ts.isArrayLiteralExpression(list)) throw invalid();
  const values: string[] = [];
  for (const value of list.elements) {
    if (ts.isStringLiteral(value)) values.push(value.text);
    else if (ts.isSpreadElement(value) && value.expression.getText() === "CLI_BRIDGE_ROLES" &&
      usesCliRoleImport(call.getSourceFile())) {
      values.push(...CLI_BRIDGE_ROLES);
    } else throw invalid();
  }
  if (!values.length || values.some(role => !USER_ROLES.some(known => known === role))) throw invalid();
  return values;
}

/** Direct denial branches in the handler. Discarded predicates and checks inside callbacks do not count. */
function accessCalls(body: ts.Statement, surface: Surface, path: string, roles?: string[]): string[] {
  const checks = new Set<string>();
  const assignments = new Map<string, string>();
  const statements = ts.isBlock(body) ? body.statements : [body];
  for (const [index, statement] of statements.entries()) {
    const previous = statements[index - 1];
    if (stops(statement) || (ts.isIfStatement(statement) && statement.expression.kind === K.TrueKeyword && stops(statement.thenStatement))) break;
    if (ts.isVariableStatement(statement)) for (const { name, initializer } of statement.declarationList.declarations) {
      if (!initializer) continue;
      const value = unwrap(initializer);
      if (!ts.isCallExpression(value)) continue;
      const fn = value.expression.getText();
      assignments.set(name.getText(), fn);
      if (surface === "studio" && path === "/runs/{}/report" && fn === "studioStoredRunReport" &&
          value.arguments[3]?.getText() === "auth") checks.add(fn);
      if (surface === "studio" && path === "/onboarding/status" && fn === "onboardingStatusForApi" &&
          value.getText().includes("authAgentId: auth.agentId") && value.getText().includes("isAdmin: auth.isAdmin")) checks.add(fn);
    }
    if (surface === "studio" && path === "/passport/badge" && ts.isExpressionStatement(statement)) {
      const expr = unwrap(statement.expression);
      if (ts.isCallExpression(expr) && expr.expression.getText() === "handleStudioPassportBadge" &&
          expr.getText().includes("requireRoles")) checks.add("handleStudioPassportBadge");
    }
    if (!ts.isIfStatement(statement) || !stops(statement.thenStatement)) continue;
    // Pairing has two separate grants. The named-agent branch returns before the LAN login guard.
    if (path === "/pair/create" && statement.expression.getText() === "wantsAgentPair") {
      const bridge: string[] = [];
      accessCalls(statement.thenStatement, surface, path + "/agent", bridge);
      if (bridge.slice().sort().join(",") !== "OPERATOR,OWNER") throw new Error("Review the agent pairing role guard");
      roles?.push(...bridge);
    }
    const test = unwrap(statement.expression);
    const condition = test.getText();
    if (surface === "host") {
      if (assignments.get("auth") === "requireHostAccess" && /^!auth\.ok(?:$| \|\| )/.test(condition)) checks.add("requireHostAccess");
      continue;
    }
    if (ts.isPrefixUnaryExpression(test) && test.operator === K.ExclamationToken && ts.isCallExpression(test.operand)) {
      const fn = test.operand.expression.getText();
      if (fn === "requireRouteRoles" || fn === "requireRoles") {
        const selected = guardRoleList(test.operand, previous);
        if (path === "/pair/create" && (selected.join(",") !== "OWNER" || !roles?.length)) throw new Error("Review the LAN pairing owner guard");
        roles?.push(...selected);
        checks.add(fn);
      }
      if (fn === "hasScope") {
        const [principal, name] = test.operand.arguments;
        if (principal?.getText() === "auth" && name && ts.isStringLiteral(name) && /^[\w:-]+$/.test(name.text)) checks.add(fn);
      }
    }

    if (/^(?:!hasScope\(auth, "[\w:-]+"\)\s*&&\s*)+!hasAnyRole\(\[\.\.\.auth\.roles\], \["[A-Z, "]+"]\)$/.test(condition)) checks.add("hasScope");
    if (condition === "query === null" && assignments.get("query") === "valueReadQuery") checks.add("valueReadQuery");
    if (condition === "!leaseCheck.ok" && assignments.get("leaseCheck") === "verifyLeaseForScope") checks.add("verifyLeaseForScope");
    if (path === "/truthguard/validate" && /^!\(\s*auth\.roles\.has\(/.test(condition)) checks.add("auth.roles.has");
    if (path === "/agents/{}/status" && condition === "!auth.isAdmin && auth.agentId !== agentId && !canViewWorkspaceAgent" &&
        assignments.get("canViewWorkspaceAgent") === "hasAnyRole") checks.add("hasAnyRole");
    if (path === "/runs/{}/report.md" && condition === "!auth.isAdmin && auth.agentId && report.agentId !== auth.agentId" &&
        statement.thenStatement.getText().includes("403")) checks.add("report.agentId");
  }
  if (path === "/pair/create" && !checks.has("requireRoles")) throw new Error("Missing LAN pairing owner guard");
  return [...checks];
}

/** The main gate must guard its own request block. A nested route's local login check cannot move this boundary. */
function authBoundary(source: ts.SourceFile) {
  const gates: { block: ts.Block; start: number }[] = [];
  function walk(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "auth" && node.initializer && ts.isCallExpression(node.initializer)
        && node.initializer.expression.getText() === "authenticate") {
      const block = node.parent.parent.parent;
      if (ts.isBlock(block) && (ts.isTryStatement(block.parent) || ts.isFunctionLike(block.parent))) {
        const next = block.statements[block.statements.indexOf(node.parent.parent as ts.Statement) + 1];
        if (next && ts.isIfStatement(next) && next.expression.getText() === "!auth" &&
            stops(next.thenStatement)) gates.push({ block, start: next.end });
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  return gates.length === 1 ? gates[0] : undefined;
}

/** These handlers dispatch on a path after a prefix was removed. Record the public path at the call site. */
function relativeScope(file: string, name: string, context: Context): Context {
  const project = "/api/v1/a4/projects/{}";
  const scope = (roots: Record<string, string>, method?: string) => ({ ...context, roots: { pathname: "", ...roots }, method });
  if (file.endsWith("/a4Router.ts")) {
    if (name === "projectRead") return scope({ rest: project }, "GET");
    if (name === "projectMutation") return scope({ rest: project }, "POST");
    if (name === "dispatch") return scope({ rest: "/api/v1/a4", tail: project });
  }
  if (name === "handleA4ReleaseRoute") return scope({ tail: project });
  if (["handleA4StageRoute", "handleAssembleRoute", "handleAdaptRoute", "handleMechanicRoute", "handleConnectRoute"].includes(name)) return scope({ tail: project }, "POST");
  if (name === "handleMarketplaceRoute") return scope({ sub: "/api/v1/marketplace", subAfterName: "/api/v1/marketplace/packs/{}" });
  if (file.endsWith("/operatorRouter.ts") && name === "dispatch") return scope({ rest: literal(context.values.get("PREFIX")!, context.values) });
  if (name === "handleConsoleReadRoute") return scope({ rest: literal(context.values.get("PREFIX")!, context.values) }, "GET");
  if (file.endsWith("/consoleReadRoutes2.ts")) return scope({ rest: "/api/v1/console" }, "GET");
  return context;
}

/** The matching family does readiness work. Its individual endpoints are checked separately. */
function preparation(node: ts.IfStatement): boolean {
  const body = node.thenStatement.getText();
  const match = /^pathname\.startsWith\("\/(audit|value|passport)\/"\)$/.exec(node.expression.getText());
  return (node.expression.getText() === '(req.method === "GET" && (pathname === "/audit/policy" || pathname === "/audit/map/active")) || (req.method === "POST" && (pathname === "/audit/policy/apply" || pathname === "/audit/map/apply"))' &&
        /^policyMapReadiness = captureAuditPolicyMapReadiness\(/.test(body))
    || (match !== null && body.trimStart().startsWith("{") && body.includes("const gate = " + match[1] + "ReadinessGate(options.workspace);"))
    || (node.expression.getText() === 'pathname === "/auth/start" || pathname === "/auth/login" || pathname === "/auth/first-owner" || pathname === "/auth/owner-check" || pathname === "/auth/unlock"'
      && /^\{\s*if \(!authLimiter\(/.test(body) && ts.isBlock(node.thenStatement) && node.thenStatement.statements.length === 1);
}

export function scanDispatch(surface: Surface, file: string, text: string,
  scope: Scope = { roots: { pathname: "" } }): Inventory {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const boundary = surface === "studio" ? authBoundary(source) : undefined;
  const result: Inventory = { routes: [], problems: [] };
  if (surface === "studio" && !boundary) result.problems.push(file + " must have one authentication gate");
  const where = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  function visit(node: ts.Node, inherited: Context): void {
    const enclosing = ts.isFunctionDeclaration(node) ? relativeScope(file, node.name?.text ?? "", inherited) : inherited;
    const ctx = ts.isBlock(node) ? { ...enclosing, values: new Map(enclosing.values) } : enclosing;
    if (file.endsWith("/a4Router.ts") && ts.isBlock(node) && ts.isIfStatement(node.parent) &&
        node.parent.elseStatement === node && node.parent.expression.getText() === 'route.method === "GET"') ctx.method = "POST";
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      ctx.values.set(node.name.text, node.initializer);
      const alias = ctx.roots[unwrap(node.initializer).getText()];
      if (alias !== undefined) ctx.roots = { ...ctx.roots, [node.name.text]: alias };
    }
    const apiPath = (pattern: Pattern) => {
      if (pattern.path) result.routes.push({ method: pattern.method ?? ctx.method ?? "*", path: pathShape(pattern.path),
        where: where(node), access: "api", checks: [] });
    };
    if (ts.isIfStatement(node) && surface === "api" && node.thenStatement.getText() === "return false;") {
      const verb = /^(?:req\.)?method !== ["']([A-Z]+)["'] \|\| /.exec(node.expression.getText())?.[1];
      function negativeRoutes(expression: ts.Expression): void {
        const condition = unwrap(expression);
        if (!ts.isBinaryExpression(condition)) return;
        const { left, right, operatorToken } = condition;
        if (operatorToken.kind === K.ExclamationEqualsEqualsToken && ts.isStringLiteralLike(right) &&
            Object.hasOwn(ctx.roots, left.getText())) {
          apiPath({ path: ctx.roots[left.getText()] + right.text, method: verb });
        }
        negativeRoutes(left);
        negativeRoutes(right);
      }
      negativeRoutes(node.expression);
    }
    if (ts.isIfStatement(node) && surface === "api") {
      const guard = node.expression.getText();
      const single = /^pathname !== "(\/api\/v1\/[^"]+)" \|\| method !== "([A-Z]+)"$/.exec(guard);
      if (single && node.thenStatement.getText().includes("return true;")) apiPath({ path: single[1], method: single[2] });
      if (node.thenStatement.getText() === "return false;" && /^!\w+(?: && !\w+)+$/.test(guard)) {
        for (const name of guard.split(" && ")) {
          const binding = ctx.values.get(name.slice(1));
          if (binding && ts.isBinaryExpression(binding) && binding.getText().startsWith("pathname === "))
            for (const pattern of patterns(binding, ctx)) apiPath(pattern);
        }
      }
      if (node.thenStatement.getText() === "return false;" && guard.endsWith(' || (method !== "GET" && method !== "POST")')) {
        const match = ctx.values.get("agentId");
        if (match && guard.includes("agentId === undefined")) {
          const selector = ts.isConditionalExpression(match) ? match.whenFalse : match;
          for (const pattern of patterns(selector, ctx)) for (const method of ["GET", "POST"]) apiPath({ ...pattern, method });
        }
      }
    }
    if (ts.isSwitchStatement(node) && hasPath(node.expression, ctx)) {
      const root = ctx.roots[node.expression.getText()];
      if (root === undefined || surface !== "api") result.problems.push(where(node) + " unclassified route switch");
      else for (const clause of node.caseBlock.clauses) if (ts.isCaseClause(clause)) {
        apiPath({ path: root + literal(clause.expression, ctx.values) });
      }
    }
    if (surface === "api" && ts.isVariableDeclaration(node) && node.initializer) {
      const expr = node.initializer;
      const value = ts.isBinaryExpression(expr) && expr.operatorToken.kind === K.QuestionQuestionToken ? expr.left : expr;
      if (ts.isCallExpression(value) && hasPath(value, ctx)) {
        try {
          for (const pattern of callPaths(value, ctx) ?? []) {
            if (node.name.getText() === "clockParams" && pattern.path?.endsWith("/:action")) {
              const lookup = ctx.values.get("CLOCK_ACTION_METHODS");
              if (!lookup || !ts.isObjectLiteralExpression(lookup)) throw new Error("unknown clock action map");
              for (const entry of lookup.properties) {
                if (!ts.isPropertyAssignment(entry) || !ts.isStringLiteral(entry.initializer)) throw new Error("unknown clock action");
                apiPath({ path: pattern.path.replace(":action", entry.name.getText().replace(/["']/g, "")), method: entry.initializer.text });
              }
            } else apiPath(pattern);
          }
        } catch (error) { result.problems.push(where(node) + " " + String(error)); }
      }
    }
    if (ts.isIfStatement(node) && !preparation(node)) {
      try {
        if (surface === "api" && node.expression.getText() === "method === \"POST\" && await handleSkillsCarry(pathname, req, res, context)" && stops(node.thenStatement)) {
          const carry = scanDispatch("api", "src/api/skillsCarry.ts", readFileSync("src/api/skillsCarry.ts", "utf8"), { roots: { pathname: "" }, method: "POST" });
          result.routes.push(...carry.routes);
          result.problems.push(...carry.problems);
          return;
        }
        if (surface === "studio" && node.expression.getText().startsWith("await answerLockRoute({ workspace: options.workspace, req, res, pathname,") && stops(node.thenStatement)) {
          const lock = readFileSync("src/auth/lock.ts", "utf8");
          const paths = /const LOCK_ROUTES = (\[[^\]]+\]);/.exec(lock);
          if (!paths || !lock.includes('if (req.method !== "POST" || !LOCK_ROUTES.includes(pathname)) return false;') ||
              !lock.includes("token ? verifyTrackedSessionToken({ workspace, token })") || !lock.includes("if (!token || !payload || !(ok || locked)) answer(401,") ||
              !lock.includes("!origins.includes(req.headers.origin)")) throw new Error("Review sign-in lock admission");
          for (const path of JSON.parse(paths[1]!) as string[]) {
            result.routes.push({ path, method: "POST", where: where(node), access: "guarded", checks: ["verifyTrackedSessionToken"] });
          }
          return;
        }
        for (const branch of patterns(node.expression, ctx)) {
          if (!branch.path) continue;
          let path = branch.path;
          if (branch.suffix) path = path.replace(/\/\*$/, "/{}") + branch.suffix;
          if (surface === "host" && path === "/host/*" &&
              node.expression.getText() === 'pathname.startsWith("/host/") && pathname !== "/host/healthz" && pathname !== "/host/readyz"' &&
              node.thenStatement.getText().includes("leasePresentForRequest(req, url)")) continue;
          const guardedRoles: string[] = [];
          const checks = surface === "api" ? [] : accessCalls(node.thenStatement, surface, pathShape(path), guardedRoles);
          const owner = ctx.values.get("ownerMayWrite");
          if (surface === "studio" && ts.isBlock(node.thenStatement) && node.thenStatement.statements[0]?.getText() === "if (!ownerMayWrite()) return;" &&
              owner && ts.isArrowFunction(owner) && ts.isBlock(owner.body) && owner.body.statements[0]?.getText() === 'if (!requireRouteRoles(["OWNER"])) return false;') {
            checks.push("requireRouteRoles");
            guardedRoles.push("OWNER");
          }
          if (path === "/cli/validate" && ts.isBlock(node.parent) && ts.isIfStatement(node.parent.parent) &&
              node.parent.parent.expression.getText().includes('"POST /cli/validate"') &&
              accessCalls(node.parent.statements[0]!, surface, path).includes("requireRoles")) continue;
          if (path === "@handleStudioEsignRoutes" && node.expression.getText().includes("auth, requireRouteRoles,") && stops(node.thenStatement)) checks.push("handleStudioEsignRoutes");
          const access = surface === "api" ? "api" : node.getStart() < (boundary?.start ?? 0) ? "before" :
            checks.length ? "guarded" : surface === "host" ? "host" : "after";
          const redirect = surface === "host" && node.expression.getText() === "isDefaultWorkspaceAlias" &&
            node.thenStatement.getText().includes('res.statusCode = 307;') && node.thenStatement.getText().includes('res.setHeader("location", `/w/') &&
            stops(node.thenStatement);
          result.routes.push({ method: branch.method ?? ctx.method ?? "*", path: pathShape(path), where: where(node), access, checks, redirect,
            ...(guardedRoles.length ? { guardedRoles: [...new Set(guardedRoles)] } : {}) });
        }
      } catch (error) {
        result.problems.push(where(node) + " " + String(error));
      }
    }
    ts.forEachChild(node, child => visit(child, ctx));
    if (surface === "api" && ts.isIfStatement(node) && ts.isBlock(node.parent) && node.thenStatement.getText() === "return false;") {
      const keep = /^(?:route\.|req\.)?method !== ["']([A-Z]+)["']$/.exec(node.expression.getText());
      if (keep) ctx.method = keep[1];
    }
  }
  visit(boundary?.block ?? source, { ...scope, values: new Map(), surface });
  return result;
}

type Servers = readonly { url: string }[];
type Paths = Record<string, Record<string, unknown>>;

type Reference = { paths: Paths; servers?: Servers };

type Listener = "studio" | "host" | "gateway";
type Handlers = Record<Listener, ReadonlySet<string>>;
const studioPort = resolveListenPolicy({ env: {}, hostMode: false }).apiPort;
const gatewayPort = defaultGatewayConfig().listen.port;

/** The Bridge is served by Studio. The separate model gateway has a different listener. */
function referenceServer(url: string): { listener: Listener; base: string } {
  const parsed = new URL(url, "https://studio.invalid");
  const base = parsed.pathname.replace(/\/$/, "");
  if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash) {
    if (parsed.origin === "https://{workspacehost}") return { listener: "host", base };
    if ((url.startsWith("/") && parsed.origin === "https://studio.invalid") || parsed.origin === "https://{host}") {
      return { listener: "studio", base };
    }
    if (parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname)) {
      if (parsed.port === String(studioPort)) return { listener: "studio", base };
      if (parsed.port === String(gatewayPort)) return { listener: "gateway", base };
    }
  }
  throw new Error("Unrecognized API listener " + url);
}

function describedOperations(doc: Reference) {
  const operations: Array<{ listener: Listener; method: string; path: string; alternatives: string[][] }> = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [verb, operation] of Object.entries(item)) {
      const method = verb.toUpperCase();
      if (!verbs.test(method)) continue;
      const servers = (operation as { servers?: Servers }).servers ?? (item.servers as Servers | undefined) ?? doc.servers;
      const bases = servers?.length ? servers.map(s => referenceServer(s.url)) : [referenceServer("/")];
      const parameters = [...(Array.isArray(item.parameters) ? item.parameters : []),
        ...((operation as { parameters?: unknown[] }).parameters ?? [])];
      for (const { listener, base } of bases) {
        const alternatives: string[][] = [];
        for (const param of parameters) {
          if (param?.in !== "path" || !Array.isArray(param.schema?.enum)) continue;
          const values: unknown[] = param.schema.enum;
          alternatives.push(values.filter((value): value is string => typeof value === "string")
            .map(value => pathShape(base + path.replace("{" + param.name + "}", value))));
        }
        operations.push({ listener, method, path: pathShape(base + path), alternatives });
      }
    }
  }
  return operations;
}

export function describedRoutes(doc: Reference, target: Listener = "studio"): string[] {
  const names = new Set<string>();
  for (const { listener, method, path, alternatives } of describedOperations(doc)) {
    if (listener !== target) continue;
    for (const route of [path, ...alternatives.flat()]) names.add(method + " " + route);
  }
  return [...names].sort();
}

/** Reverse check. A literal such as /runs must not pass merely because it also
 * fits /{runId}. Only paths declared as enums may represent several handlers.
 * Hosted aliases follow the workspace router's explicit /api rewrite. */
export function undispatchedDescriptions(doc: Reference, dispatch: Handlers): string[] {
  const missing = new Set<string>();
  for (const { listener, method, path, alternatives } of describedOperations(doc)) {
    const serves = (route: string) => {
      const hosted = "/w/%7BworkspaceId%7D";
      let actual = route;
      if (listener === "studio" && route.startsWith(hosted + "/")) {
        actual = route.slice(hosted.length);
        if (actual.startsWith("/api/") && actual !== "/api/v1" && !actual.startsWith("/api/v1/")) actual = actual.slice("/api".length);
      }
      return dispatch[listener].has(method + " " + actual);
    };
    if (!serves(path) && !alternatives.some(options => options.length > 0 && options.every(serves))) missing.add(listener + " " + method + " " + path);
  }
  return [...missing].sort();
}

export function publicInventory(paths: Iterable<string>, registry: readonly { prefixes: readonly string[]; auth: string }[]) {
  return {
    paths: [...paths].sort(),
    prefixes: registry.filter(route => route.auth === "public").flatMap(route => route.prefixes).sort()
  };
}
