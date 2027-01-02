import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { enforceRoleOrAdmin } from "../src/auth/rbac.js";
import { USER_ROLES, type UserRole } from "../src/auth/roles.js";
import { answerJson } from "../src/utils/answerJson.js";
import { withDecisionCode } from "../src/studio/studioEsignRoutes.js";
import { landedText } from "./helpers/landedSource.js";

const prefix = "unused-code/2026-10-01-main/studio-route-role-context";
const map = JSON.parse(readFileSync(resolve(prefix, "restoration.json"), "utf8")) as {
  files: Array<{ archivePath: string; sha256: string }>;
  helperText: string;
  calls: Array<{ text: string; replacement: string; roles: UserRole[]; line: number }>;
};
const originalBytes = readFileSync(resolve(map.files[0].archivePath));
if (createHash("sha256").update(originalBytes).digest("hex") !== map.files[0].sha256) {
  throw new Error("Archived Studio source changed");
}
const original = originalBytes.toString("utf8");
const current = readFileSync(resolve("src/studio/studioServer.ts"), "utf8");

// Keep the archived restoration map at 232. Apply reviewed changes at its original
// zero-based positions, in descending order so insertions do not shift later edits.
const humanRoles: UserRole[] = ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"];
function reviewed(route: string, roles: UserRole[], denyLease = false) {
  const text = `requireRoles({ auth, res, workspace: options.workspace, roles: ${JSON.stringify(roles)} })`;
  return { route, roles, text, denyLease };
}
const expectedCalls = map.calls.map(row => ({ text: row.text, roles: row.roles, route: "", denyLease: false }));
expectedCalls.splice(203, 1, reviewed('pathname === "/integrations/test" && req.method === "POST"', ["OWNER"]));
expectedCalls.splice(151, 1, reviewed('approvalCancelMatch && req.method === "POST"', humanRoles));
expectedCalls.splice(123, 0,
  reviewed('pathname === "/users/password" && req.method === "POST"', ["OWNER"]),
  reviewed('pathname === "/users/notices/read" && req.method === "POST"', humanRoles),
  reviewed('pathname === "/leases" && req.method === "GET"', ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"]));
expectedCalls.splice(119, 0, reviewed('pathname === "/users/full-name" && req.method === "POST"', humanRoles));
expectedCalls.splice(82, 0,
  reviewed('caseDownloadMatch && req.method === "GET"', ["AUDITOR", "OWNER"], true),
  reviewed('caseReviewMatch && req.method === "GET"', ["APPROVER", "AUDITOR", "OWNER"], true));

function sourceAst(source: string) {
  return ts.createSourceFile("studioServer.ts", source, ts.ScriptTarget.ES2022, true);
}
function guardDeclarations(source: string): string {
  const ast = sourceAst(source);
  return ["json", "accessContext", "requireRoles"].map(name => {
    const rows = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    if (rows.length !== 1) throw new Error("Missing actual Studio guard declaration: " + name);
    return rows[0].getText(ast);
  }).join("\n");
}
function contextDeclaration(source: string): string {
  const ast = sourceAst(source);
  const rows: ts.VariableStatement[] = [];
  function walk(node: ts.Node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(row =>
      ts.isIdentifier(row.name) && row.name.text === "requireRouteRoles")) rows.push(node);
    ts.forEachChild(node, walk);
  }
  walk(ast);
  if (rows.length !== 1) throw new Error("Missing actual Studio request role context");
  return rows[0].getText(ast);
}
function currentGuardCalls(source: string): string[] {
  const ast = sourceAst(source), rows: string[] = [];
  const valueReadRoutes = new Set([
    'pathname === "/value/snapshot/latest" && req.method === "GET"',
    'pathname === "/value/report" && req.method === "GET"'
  ]);
  const ownerWrites = ["add", "revoke", "roles", "password"];
  let ownerGuard: ts.CallExpression | undefined;
  let valueReadGuard: ts.CallExpression | undefined;
  let documentGuard: ts.CallExpression | undefined;
  function walk(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === "ownerMayWrite") {
      const fn = node.initializer;
      const first = fn && ts.isArrowFunction(fn) && ts.isBlock(fn.body) ? fn.body.statements[0] : undefined;
      if (ownerGuard || !first || !ts.isIfStatement(first) || first.getText(ast) !== 'if (!requireRouteRoles(["OWNER"])) return false;'
        || !ts.isPrefixUnaryExpression(first.expression) || !ts.isCallExpression(first.expression.operand)) {
        throw new Error("Studio owner write guard changed");
      }
      ownerGuard = first.expression.operand;
    }
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "ownerMayWrite") {
      const guard = node.parent.parent, body = guard.parent, branch = body.parent;
      const route = 'pathname === "/users/' + ownerWrites.shift() + '" && req.method === "POST"';
      if (!ownerGuard || !ts.isIfStatement(branch) || branch.expression.getText(ast) !== route
        || !ts.isBlock(body) || branch.thenStatement !== body || body.statements[0] !== guard
        || guard.getText(ast) !== "if (!ownerMayWrite()) return;") throw new Error("Studio owner write changed for " + route);
      rows.push(ownerGuard.getText(ast));
    }
    // The reference download was added after the 232-call refactor. Verify its direct refusal
    // separately so none of the original route positions move or disappear from the comparison.
    if (ts.isIfStatement(node) && node.expression.getText(ast) === 'pathname === "/openapi.yaml" && req.method === "GET"') {
      const first = ts.isBlock(node.thenStatement) ? node.thenStatement.statements[0] : undefined;
      const test = first && ts.isIfStatement(first) ? first.expression : undefined;
      if (documentGuard || !first || !ts.isIfStatement(first) || first.thenStatement.getText(ast) !== "return;"
        || !test || !ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken
        || !ts.isCallExpression(test.operand) ||
        test.operand.getText(ast) !== 'requireRouteRoles(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"])') {
        throw new Error("Actual Studio API reference guard changed");
      }
      documentGuard = test.operand;
    }
    // Follow-up 9 shares these two routes' lease and role check in valueReadQuery.
    // Count the actual role guard at each guarded route instead of at its definition.
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "valueReadQuery") {
      const helper = node.initializer;
      const first = helper && ts.isArrowFunction(helper) && ts.isBlock(helper.body) ? helper.body.statements[0] : undefined;
      const condition = first && ts.isIfStatement(first) ? first.expression : undefined;
      const gate = condition && ts.isBinaryExpression(condition) ? condition.right : undefined;
      if (valueReadGuard || !first || !ts.isIfStatement(first) || first.thenStatement.getText(ast) !== "return null;"
        || !condition || !ts.isBinaryExpression(condition) || condition.operatorToken.kind !== ts.SyntaxKind.BarBarToken
        || condition.left.getText(ast) !== "denyValueLeaseAccess()" || !gate || !ts.isPrefixUnaryExpression(gate)
        || gate.operator !== ts.SyntaxKind.ExclamationToken || !ts.isCallExpression(gate.operand)
        || gate.operand.getText(ast) !== 'requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])') {
        throw new Error("Actual Studio shared value-read role guard changed");
      }
      valueReadGuard = gate.operand;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "valueReadQuery") {
      let branch: ts.Node | undefined = node.parent;
      while (branch && !ts.isIfStatement(branch)) branch = branch.parent;
      if (!valueReadGuard || !branch || !ts.isIfStatement(branch) || !ts.isBlock(branch.thenStatement)
        || !valueReadRoutes.delete(branch.expression.getText(ast))
        || branch.thenStatement.statements[0]?.getText(ast) !== "const query = valueReadQuery();"
        || branch.thenStatement.statements[1]?.getText(ast) !== "if (query === null) return;") {
        throw new Error("Actual Studio value-read route guard usage changed");
      }
      rows.push(valueReadGuard.getText(ast));
    }
    if (ts.isCallExpression(node) && node !== ownerGuard && node !== valueReadGuard && node !== documentGuard && ts.isIdentifier(node.expression) && node.expression.text === "requireRouteRoles") {
      let call = node.getText(ast);
      const argument = node.arguments[0];
      if (argument && ts.isIdentifier(argument)) {
        let scope: ts.Node | undefined = node.parent;
        while (scope && !ts.isBlock(scope)) scope = scope.parent;
        const bindings = scope && ts.isBlock(scope) ? scope.statements.filter(ts.isVariableStatement)
          .filter(statement => (statement.declarationList.flags & ts.NodeFlags.Const) !== 0)
          .flatMap(statement => [...statement.declarationList.declarations])
          .filter(row => row.pos < node.pos && ts.isIdentifier(row.name) && row.name.text === argument.text) : [];
        const initializer = bindings.length === 1 ? bindings[0]?.initializer : undefined;
        if (!initializer || !ts.isArrayLiteralExpression(initializer) || !initializer.elements.every(ts.isStringLiteral)) {
          throw new Error("Actual Studio role argument needs its local constant array declaration");
        }
        call = `requireRouteRoles(${initializer.getText(ast)})`;
      }
      const expected = expectedCalls[rows.length];
      if (expected?.route) {
        const guard = node.parent.parent;
        const body = guard.parent;
        const branch = body.parent;
        if (!ts.isIfStatement(branch) || branch.expression.getText(ast) !== expected.route
          || !ts.isBlock(body) || branch.thenStatement !== body || body.statements[expected.denyLease ? 1 : 0] !== guard
          || (expected.denyLease && body.statements[0]?.getText(ast) !== "if (denyAuditLeaseAccess()) return;")
          || !ts.isIfStatement(guard) || guard.expression.getText(ast) !== "!" + call
          || !["return;", "{return;}"].includes(guard.thenStatement.getText(ast).replace(/\s/g, ""))
          || !argument || !ts.isArrayLiteralExpression(argument) || argument.elements.length !== expected.roles.length
          || argument.elements.some((role, i) => !ts.isStringLiteral(role) || role.text !== expected.roles[i])) {
          throw new Error("Studio role guard changed for " + expected.route);
        }
      }
      rows.push(call);
    }
    // P2-08 moved the human-role guard of GET /passport/badge into passportBadgeRead.ts, unchanged:
    // the same four roles through the same requireRoles. Count it at its route position.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "handleStudioPassportBadge") {
      const badge = readFileSync(resolve("src/studio/passportBadgeRead.ts"), "utf8");
      if (!badge.includes('const roles: UserRole[] = ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"];')
        || !badge.includes("if (!self && !requireRoles({ auth: params.auth, res, workspace, roles })) return;")) {
        throw new Error("Actual Studio passport badge role guard changed");
      }
      rows.push('requireRouteRoles(["VIEWER", "OPERATOR", "AUDITOR", "OWNER"])');
    }
    // HP-40 moved the approve/decide route into studioEsignRoutes.ts with the same three roles through Studio's own
    // requireRouteRoles (passed in). Count it at its route position; its new signing-statement route uses the same roles.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "handleStudioEsignRoutes") {
      const esign = readFileSync(resolve("src/studio/studioEsignRoutes.ts"), "utf8");
      if (!/\bauth, requireRouteRoles,/.test(node.getText(ast))
        || !esign.includes('const DECIDER_ROLES: UserRole[] = ["APPROVER", "OWNER", "AUDITOR"];')
        || esign.split("if (!ctx.requireRouteRoles(DECIDER_ROLES)) return;").length !== 3
        || !/async function decideRoute\([^)]*\): Promise<void> \{\n  if \(!ctx\.requireRouteRoles\(DECIDER_ROLES\)\) return;/.test(esign)) {
        throw new Error("Actual Studio approval decision role guard changed");
      }
      rows.push('requireRouteRoles(["APPROVER", "OWNER", "AUDITOR"])');
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  if (ownerWrites.length || !documentGuard || valueReadRoutes.size > 0 || rows.length !== expectedCalls.length) throw new Error("Actual Studio guard call inventory changed");
  return rows;
}

const vaultMap = JSON.parse(readFileSync(resolve("unused-code/2026-10-02-main/studio-vault-signing-context/restoration.json"), "utf8")) as {
  helperText: string; guards: Array<{ text: string; replacement: string }>;
};
function undoVaultSharing(source: string): string {
  if (source.split(vaultMap.helperText).length !== 2) throw new Error("Signing-vault helper inventory changed");
  let restored = source.replace(vaultMap.helperText, "");
  const ast = sourceAst(restored), guards: ts.IfStatement[] = [];
  function walk(node: ts.Node) {
    if (ts.isIfStatement(node) && node.expression.getText(ast) === "!requireUnlockedVaultForSigning()") guards.push(node);
    ts.forEachChild(node, walk);
  }
  walk(ast);
  if (guards.length !== vaultMap.guards.length) throw new Error("Signing-vault caller inventory changed");
  for (let i = guards.length - 1; i >= 0; i--) {
    if (guards[i].getText(ast) !== vaultMap.guards[i].replacement) throw new Error("Signing-vault caller bytes changed");
    restored = restored.slice(0, guards[i].getStart(ast)) + vaultMap.guards[i].text + restored.slice(guards[i].end);
  }
  return restored;
}

type Actor = { isAdmin: boolean; username: string | null; roles: Set<UserRole>; sessionAuthSource?: string };
type Response = { statusCode: number; setHeader: (name: string, value: string) => void; end: (body: string) => void };
type Guard = () => boolean;
type Factory = (auth: Actor, res: Response, options: { workspace: string }, admitted: () => void) => Guard[];

function guardFactory(source: string, shared: boolean, verify: (workspace: string) => { valid: boolean }): Factory {
  // Execute the real private Studio guard and request helper, with real RBAC.
  // Only signature IO and subsequent domain work are controlled fixture seams.
  const calls = shared ? currentGuardCalls(source) : expectedCalls.map(row => row.text);
  const factory = `function make(auth, res, options, admitted) {
    ${shared ? contextDeclaration(source) : ""}
    return [${calls.map(call => `() => {
      if (!${call}) return false;
      admitted(); return true;
    }`).join(",\n")}];
  }\nexports.make = make;`;
  const compiled = ts.transpileModule(guardDeclarations(source) + "\n" + factory, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true
  });
  if (compiled.diagnostics?.some(row => row.category === ts.DiagnosticCategory.Error)) {
    throw new Error("Actual guard fragment did not compile");
  }
  const exports: { make?: Factory } = {};
  // P0-23: json() labels 2xx result bodies; these guard fragments only answer with refusals.
  const withClaimBody = (_res: unknown, _status: number, body: unknown) => body;
  runInNewContext(compiled.outputText, { exports, enforceRoleOrAdmin, verifyUsersConfigSignature: verify, withClaimBody, withDecisionCode, answerJson }, { timeout: 1_000 });
  return exports.make!;
}

let events: unknown[] = [];
let signatureValid = true;
let signatureThrows = false;
const verify = (workspace: string) => {
  events.push(["signature", workspace]);
  if (signatureThrows) throw new Error("owned signature fixture refusal");
  return { valid: signatureValid };
};
const before = guardFactory(original, false, verify);
const after = guardFactory(current, true, verify);

function outcome(factory: Factory, call: number, actor: Actor, valid = true, throws = false) {
  events = []; signatureValid = valid; signatureThrows = throws;
  const auth = new Proxy(actor, { get(target, key, receiver) {
    events.push(["actor", String(key)]); return Reflect.get(target, key, receiver);
  } });
  const response: Response = {
    statusCode: 0,
    setHeader(name, value) { events.push(["header", name, value]); },
    end(body) { events.push(["body", body]); }
  };
  const options = { get workspace() { events.push(["workspace"]); return "owned-workspace-fixture"; } };
  let admitted = 0;
  try {
    const allowed = factory(auth, response, options, () => { admitted++; events.push(["admitted"]); })[call]();
    return { allowed, status: response.statusCode, admitted, events: [...events] };
  } catch (error) {
    const failure = error as Error;
    return { error: { name: failure.name, message: failure.message }, status: response.statusCode, admitted, events: [...events] };
  }
}
const actor = (roles: UserRole[], overrides: Partial<Actor> = {}): Actor => ({
  isAdmin: false, username: "owned-human-fixture", roles: new Set(roles), ...overrides
});
const cases = [
  ...USER_ROLES.map(role => ({ name: "valid signature / " + role, actor: actor([role]), valid: true })),
  ...USER_ROLES.map(role => ({ name: "invalid signature / " + role, actor: actor([role]), valid: false })),
  { name: "admin / invalid signature", actor: actor([], { isAdmin: true, username: null }), valid: false },
  { name: "missing username / valid signature", actor: actor(["OWNER"], { username: null }), valid: true },
  { name: "no roles / valid signature", actor: actor([]), valid: true },
  { name: "workspace-router viewer / invalid local signature", actor: actor(["VIEWER"], { sessionAuthSource: "WORKSPACE_ROUTER" }), valid: false },
  { name: "workspace-router agent / invalid local signature", actor: actor(["AGENT"], { sessionAuthSource: "WORKSPACE_ROUTER" }), valid: false },
  { name: "multiple ordinary roles", actor: actor(["VIEWER", "AUDITOR", "OPERATOR"]), valid: true }
];
const groups = [...new Map(expectedCalls.map((row, index) => [JSON.stringify(row.roles), index])).entries()];

describe("Studio request role context sharing", () => {
  it("reverses exactly the declared calls to the complete unchanged source", () => {
    expect(map.calls).toHaveLength(232);
    const current = landedText("src/studio/studioServer.ts");
    expect(current.split(map.helperText)).toHaveLength(2);
    let restored = undoVaultSharing(current).replace(map.helperText, "");
    const ast = sourceAst(restored), calls: ts.CallExpression[] = [];
    function walk(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "requireRouteRoles") calls.push(node);
      ts.forEachChild(node, walk);
    }
    walk(ast);
    expect(calls).toHaveLength(map.calls.length);
    for (let i = calls.length - 1; i >= 0; i--) {
      expect(calls[i].getText(ast)).toBe(map.calls[i].replacement);
      restored = restored.slice(0, calls[i].getStart(ast)) + map.calls[i].text + restored.slice(calls[i].end);
    }
    expect(restored).toBe(original);
  });
  it("never invokes signature IO while merely binding the request", () => {
    events = [];
    const options = { get workspace(): string { throw new Error("eager workspace read"); } };
    expect(after(actor(["OWNER"]), { statusCode: 0, setHeader() {}, end() {} }, options, () => {})).toHaveLength(238);
    expect(events).toEqual([]);
  });
  it("retains denial and prevents later domain work at every declared route position", () => {
    for (let index = 0; index < expectedCalls.length; index++) {
      const result = outcome(after, index, actor(["AGENT"]));
      expect(result, expectedCalls[index].route || "guard index " + index).toEqual(outcome(before, index, actor(["AGENT"])));
      expect(result).toMatchObject({ allowed: false, status: 403, admitted: 0 });
    }
  });
  it("retains admission at every declared route position for the actual admin guard", () => {
    for (let index = 0; index < expectedCalls.length; index++) {
      expect(outcome(after, index, actor([], { isAdmin: true }), false))
        .toEqual(outcome(before, index, actor([], { isAdmin: true }), false));
    }
  });
});
for (const [roles, index] of groups) {
  describe("actual Studio guard parity: " + roles, () => {
    for (const fixture of cases) it(fixture.name, () => {
      expect(outcome(after, index, fixture.actor, fixture.valid))
        .toEqual(outcome(before, index, fixture.actor, fixture.valid));
    });
    it("retains native signature verifier failures before later domain work", () => {
      const result = outcome(after, index, actor(["OWNER"]), true, true);
      expect(result).toEqual(outcome(before, index, actor(["OWNER"]), true, true));
      expect(result).toMatchObject({ error: { message: "owned signature fixture refusal" }, admitted: 0 });
    });
  });
}
