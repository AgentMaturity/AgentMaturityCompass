import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const deletion = /^(?:rm|rmdir|unlink|truncate)(?:Sync)?$/;
const deletionHelpers = new Set([
  "destroyProjectKey", "deleteVaultSecret", "pruneEventPayloadColumns", "removeSpillObject",
  "removeObjectAtPath", "deleteObject", "DeleteObjectCommand", "DeleteObjectsCommand",
  "unlinkContained", "removeContained", "rmContained"
]);
const transport = /^(?:fetch|fetchImpl|originalFetch|residencyFetch|httpRequest|httpsRequest|requestImpl|reqImpl|reqFn|netConnect)$/;
const native = /^(?:node:)?(?:https?|http2|net|tls|dgram|undici)$/;
const nativeMethod = /^(?:request|get|connect|createConnection|fetch|send)$/;
const fsModule = /^(?:node:)?fs(?:\/promises)?$/;
const remoteModule = /^(?:@aws-sdk\/|@azure\/storage|@google-cloud\/storage|pg$|postgres$|ssh2$|axios$|openai$|@anthropic-ai\/sdk$)/;
const storage = /^src\/(?:ops\/(?:backup|retention)\/|persistence\/(?:postgres\/|jsonl\/|sqliteSessionEventStore\.ts$)|session\/spill\/|storage\/)/;
const storageEffect = /^(?:atomicWriteFile(?:Sync)?|atomicWriteFileDurable|writeFile(?:Sync|Atomic|AtomicDurable)?|copyFile(?:Sync)?|rename(?:Sync)?|createWriteStream|putObject|backup|SyncPgClient)$/;
const worker = "src/persistence/postgres/syncPgClient.ts";
const fingerprint = (value) => createHash("sha256").update(value).digest("hex").slice(0, 16);

function scanSource(path, contents, embeddedOffset = 0) {
  const file = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true);
  const lines = contents.split(/\r?\n/);
  const imports = new Map();
  const namespaces = new Map();
  const effects = [];
  const occurrences = new Map();
  function add(kind, node, call, source = node.getText(file)) {
    const start = file.getLineAndCharacterOfPosition(node.getStart(file));
    const sig = fingerprint(source.replace(/\r\n/g, "\n"));
    const key = `${kind}:${call}:${sig}`;
    const ordinal = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, ordinal);
    effects.push({ kind, siteId: `${path}:${embeddedOffset ? "embedded:" : ""}${call}:${sig}:${ordinal}`, path, line: start.line + 1 + embeddedOffset, call,
      source: lines[start.line].trim() });
  }
  const literal = (node) => !node ? undefined : ts.isStringLiteralLike(node) ? node.text :
    ts.isAsExpression(node) ? literal(node.expression) : undefined;
  const requiredModule = (node) => node && ts.isCallExpression(node) &&
    (node.expression.getText(file) === "require" || node.expression.kind === ts.SyntaxKind.ImportKeyword)
    ? literal(node.arguments[0]) : undefined;
  function bindingOf(node) {
    if (ts.isIdentifier(node)) return imports.get(node.text) ?? (transport.test(node.text) ? ["", node.text] : undefined);
    if (ts.isPropertyAccessExpression(node)) {
      const module = namespaces.get(node.expression.getText(file));
      if (module) return [module, node.name.text];
    }
    if (ts.isConditionalExpression(node)) {
      const yes = bindingOf(node.whenTrue), no = bindingOf(node.whenFalse);
      if (yes && no && yes[1] === no[1] && native.test(yes[0]) && native.test(no[0])) return yes;
    }
    return undefined;
  }
  function bind() {
    function visit(node) {
      if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly) {
        const module = literal(node.moduleSpecifier);
        const bindings = node.importClause.namedBindings;
        if (node.importClause.name) namespaces.set(node.importClause.name.text, module);
        if (bindings && ts.isNamespaceImport(bindings)) namespaces.set(bindings.name.text, module);
        if (bindings && ts.isNamedImports(bindings)) {
          for (const e of bindings.elements) if (!e.isTypeOnly) imports.set(e.name.text, [module, (e.propertyName ?? e.name).text]);
        }
      }
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const init = ts.isAwaitExpression(node.initializer) ? node.initializer.expression : node.initializer;
        const module = requiredModule(init) ?? (ts.isIdentifier(init) ? namespaces.get(init.text) : undefined) ??
          (ts.isPropertyAccessExpression(init) && init.name.text === "promises" ? namespaces.get(init.expression.getText(file)) : undefined);
        if (module && ts.isIdentifier(node.name)) namespaces.set(node.name.text, module);
        if (module && ts.isObjectBindingPattern(node.name)) {
          for (const e of node.name.elements) if (ts.isIdentifier(e.name)) imports.set(e.name.text, [module, (e.propertyName ?? e.name).getText(file)]);
        }
        if (ts.isIdentifier(node.name)) {
          const binding = bindingOf(init);
          if (binding) imports.set(node.name.text, binding);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  bind();
  function visit(node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expr = node.expression;
      const spelling = expr.getText(file);
      const member = ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr);
      const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : ts.isElementAccessExpression(expr)
        ? literal(expr.argumentExpression) : ts.isIdentifier(expr) ? expr.text : spelling;
      const base = member ? expr.expression.getText(file) : "";
      const [module, symbol] = imports.get(name) && !member ? imports.get(name) :
        [namespaces.get(base) ?? namespaces.get(base.replace(/\.promises$/, "")) ?? namespaces.get(name) ?? "", name ?? spelling];
      if (deletionHelpers.has(symbol) || (deletion.test(symbol) &&
          (fsModule.test(module) || !member || /^(?:fs|fsp)(?:\.promises)?$/.test(base)))) {
        add("deletion", node, spelling);
      }
      if (path === "src/ops/backup/backupEngine.ts" && symbol === "writeFileAtomic" &&
          node.arguments?.[0]?.getText(file) === "outFile") add("deletion", node, "replace backup output");
      if (transport.test(symbol) ||
          (native.test(module) && nativeMethod.test(symbol)) ||
          (remoteModule.test(module) && !deletionHelpers.has(symbol)) ||
          /^(?:WebSocket|XMLHttpRequest|EventSource)$/.test(symbol) ||
          (symbol === "send" && (/^src\/(?:keys\/providers|ops\/retention)\//.test(path) && base === "client")) ||
          (storage.test(path) && (storageEffect.test(symbol) || (/\/postgres\//.test(path) && /^(?:query|connect)$/.test(symbol)))) ||
          (storage.test(path) && (symbol === "openLedger" || symbol === "writeSync" ||
            (symbol === "openSync" && /\b(?:O_WRONLY|O_RDWR|O_CREAT)\b/.test(node.arguments?.[1]?.getText(file) ?? "")))) ||
          (path === worker && (symbol === "Worker" || (spelling === "port.postMessage" &&
            /^(?:request$|\{ \.\.\.request\b)/.test(node.arguments?.[0]?.getText(file) ?? "")))) ||
          (path === "packages/dsh-amc-plugin/index.mjs" && symbol === "decide") ||
          ((path === "src/keys/providerBridge.ts" || literal(node.arguments?.[0]) === "git") &&
            /^(?:(?:spawn|execFile)(?:Sync)?|boundedSpawn)$/.test(symbol)) ||
          (path === "src/gateway/server.ts" && spelling === "impl") ||
          (path === "src/toolhub/sendBranch.ts" && symbol === "runProcess") ||
          (path === "src/identity/oidc/jwtVerify.ts" && spelling === "send") ||
          (path === "src/llm/adapter/llmRuntime.ts" && symbol === "dispatchWithTimeouts") ||
          (path === "src/tools/builtin/nativeToolBreadth/governedFetch.ts" && spelling === "send") ||
          (path === "src/time/tsaClient.ts" && spelling === "(https ? httpsRequest : httpRequest)") ||
          (path === "src/sandbox/egress/shellEgressProxy.ts" && spelling === "connect")) {
        add("egress", node, spelling);
      }
      if ((requiredModule(node) || (symbol === "importOptional" && literal(node.arguments?.[1]))) &&
          remoteModule.test(requiredModule(node) ?? literal(node.arguments[1]))) add("egress", node, "load remote client");
    }
    if (ts.isImportDeclaration(node) && node.importClause && !node.importClause.isTypeOnly &&
        remoteModule.test(literal(node.moduleSpecifier))) add("egress", node, "load remote client");
    if (!embeddedOffset && ts.isNoSubstitutionTemplateLiteral(node) &&
        ((path === worker && node.text.includes("client.query(")) ||
          (path === "src/crypto/signing/signer.ts" && node.text.includes("http.request(")))) {
      effects.push(...scanSource(path, node.text, file.getLineAndCharacterOfPosition(node.getStart(file)).line));
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const sql = node.getText(file);
      if (/\bDELETE\s+FROM\b/i.test(sql)) add("deletion", node, "DELETE FROM");
      if (/\b(?:DROP|TRUNCATE)\s+TABLE\b|\bVACUUM\s+INTO\b/i.test(sql)) {
        add(/\bVACUUM\s+INTO\b/i.test(sql) ? "egress" : "deletion", node, "storage SQL");
      }
      if (/\bON\s+DELETE\s+CASCADE\b/i.test(sql)) add("deletion", node, "ON DELETE CASCADE");
      if (path === "src/workspaces/workspaceRouter.ts" && /\bfetch\s*\(/.test(sql)) add("egress", node, "embedded browser fetch");
    }
    if (ts.isMethodDeclaration(node) && node.name.getText(file) === "pruneEventPayloadColumns" && path === "src/ledger/ledger.ts") {
      add("deletion", node, "Ledger.pruneEventPayloadColumns");
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return effects;
}

export { scanSource };

function files(path) {
  return readdirSync(join(root, path), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const child = `${path}/${entry.name}`;
    if (entry.isDirectory() && !/^(?:node_modules|dist|lib|tests?|fixtures)$/.test(entry.name)) return files(child);
    return entry.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(child) &&
      !/\.(?:d\.[cm]?ts|(?:test|spec)\.[cm]?[jt]sx?)$/.test(child) ? [child] : [];
  });
}

export function discoverG23Effects() {
  return ["src", "api", "packages"].flatMap(files).flatMap(path => scanSource(path, readFileSync(join(root, path), "utf8")));
}

export function compareG23Inventory(kind, effects, sites) {
  const found = new Map(effects.filter(row => row.kind === kind).map(row => [row.siteId, row]));
  const failures = [];
  const seen = new Set();
  for (const row of sites) {
    if (seen.has(row.siteId)) failures.push(`duplicate ${kind} row: ${row.siteId}`);
    seen.add(row.siteId);
    const effect = found.get(row.siteId);
    if (!effect) failures.push(`stale ${kind} row: ${row.siteId}`);
    else if (row.path !== effect.path || row.call !== effect.call) failures.push(`incorrect ${kind} location: ${row.siteId}`);
    if (typeof row.reason !== "string" || !row.reason.trim()) failures.push(`missing ${kind} review evidence: ${row.siteId}`);
    if (row.status === "blocked-pending") {
      if (!(kind === "egress" ? /^R2[ab]$/ : /^(?:R3[abc]|R4)$/).test(row.targetPR)) failures.push(`missing or invalid target PR: ${row.siteId}`);
    } else if (row.status === "gated") {
      if (!/^(?:checkEgress|withDeletionGate|residencyFetch)\b/.test(row.gate ?? "")) failures.push(`missing gate: ${row.siteId}`);
    } else if (row.status !== "non-data-exempt") failures.push(`invalid ${kind} classification: ${row.siteId}`);
  }
  for (const effect of found.values()) if (!seen.has(effect.siteId)) {
    failures.push(`unmanaged ${kind} effect: ${effect.path}:${effect.line}: ${effect.call}`);
  }
  return failures;
}

export function checkG23Inventories() {
  const effects = discoverG23Effects();
  return Object.entries({ egress: "egress-call-sites", deletion: "deletion-executors" }).flatMap(([kind, name]) =>
    compareG23Inventory(kind, effects, JSON.parse(readFileSync(join(root, "scripts", `${name}.json`), "utf8")).sites));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const failures = checkG23Inventories();
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else console.log("G23 inventory: all recognized source effects classified");
}
