import { relative, resolve } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

const root = resolve("src/console/assets");
const file = (node: ts.Node) => relative(root, node.getSourceFile().fileName).replaceAll("\\", "/");
const at = (node: ts.Node) => `${file(node)}:${node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

test("each press in a page has one action", () => {
  // Bind the page scripts together so imports, aliases and re-exports point at their declarations.
  const pages = ts.createProgram(ts.sys.readDirectory(root, [".js"]), {
    allowJs: true, noResolve: true, noLib: true, types: [], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler
  });
  const checker = pages.getTypeChecker();
  const merged: ts.ObjectLiteralExpression[] = [];
  const screens: ts.Node[] = [];
  function visit(node: ts.Node): void {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(ts.isSpreadAssignment)) {
      const parent = node.parent;
      if ((ts.isVariableDeclaration(parent) && /acts$/i.test(parent.name.getText())) ||
          (ts.isPropertyAssignment(parent) && parent.name.getText() === "acts")) merged.push(node);
    }
    // agentPage adds the common stop buttons to each screen separately.
    if (ts.isCallExpression(node) && node.expression.getText() === "agentPage") {
      const acts = checker.getTypeAtLocation(node.arguments[1]!).getProperty("acts")?.valueDeclaration;
      if (!acts) throw new Error(`Cannot read screen actions at ${at(node)}`);
      screens.push(acts);
    }
    ts.forEachChild(node, visit);
  }
  pages.getSourceFiles().forEach(visit);

  function declaration(name: ts.Identifier): ts.Node | undefined {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).valueDeclaration;
  }

  function objects(node: ts.Node): ts.ObjectLiteralExpression[] {
    if (ts.isObjectLiteralExpression(node)) return [node];
    if (ts.isVariableDeclaration(node) && node.initializer) return objects(node.initializer);
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) return objects(node.expression);
    if (ts.isConditionalExpression(node)) return [...objects(node.whenTrue), ...objects(node.whenFalse)];
    if (ts.isIdentifier(node)) {
      const value = declaration(node);
      if (value) return objects(value);
    }
    if (ts.isPropertyAccessExpression(node)) return objects(node.expression).flatMap(obj => member(obj, node.name.text));
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      if (fn.getText() === "writes" || fn.getText() === "Object.freeze") return objects(node.arguments[0]!);
      // Preferences collects the actions of all its parts in one object.
      if (fn.getText() === "Object.assign") {
        return node.arguments.flatMap(arg => {
          if (!ts.isSpreadElement(arg)) return objects(arg);
          const map = arg.expression;
          if (ts.isCallExpression(map) && ts.isPropertyAccessExpression(map.expression) && ts.isIdentifier(map.expression.expression)) {
            const parts = declaration(map.expression.expression);
            if (parts && ts.isVariableDeclaration(parts) && parts.initializer && ts.isArrayLiteralExpression(parts.initializer)) {
              return parts.initializer.elements.flatMap(objects).flatMap(obj => member(obj, "acts"));
            }
          }
          throw new Error(`Cannot read parts at ${at(arg)}`);
        });
      }
      const value = ts.isIdentifier(fn) && declaration(fn);
      const factory = value && ts.isVariableDeclaration(value) ? value.initializer : value;
      if (factory && (ts.isArrowFunction(factory) || ts.isFunctionDeclaration(factory) || ts.isFunctionExpression(factory)) && factory.body) {
        if (!ts.isBlock(factory.body)) return objects(factory.body);
        const result: ts.ObjectLiteralExpression[] = [];
        function returned(child: ts.Node): void {
          if (ts.isFunctionLike(child)) return;
          if (ts.isReturnStatement(child) && child.expression) result.push(...objects(child.expression));
          else ts.forEachChild(child, returned);
        }
        returned(factory.body);
        return result;
      }
    }
    throw new Error(`Cannot read actions at ${at(node)}: ${node.getText().slice(0, 80)}`);
  }

  function member(obj: ts.ObjectLiteralExpression, key: string): ts.ObjectLiteralExpression[] {
    const prop = obj.properties.find(p => p.name?.getText() === key);
    if (prop && ts.isPropertyAssignment(prop)) return objects(prop.initializer);
    if (prop && ts.isShorthandPropertyAssignment(prop)) return objects(prop.name);
    return [];
  }

  const duplicates: string[] = [];
  function check(obj: ts.ObjectLiteralExpression, screen?: ts.Node): Map<string, ts.Node> {
    const seen = new Map<string, ts.Node>();
    function add(key: string, here: ts.Node): void {
      const earlier = seen.get(key);
      if (earlier) duplicates.push(`${file(obj)} ${key}: ${file(earlier)} then ${file(here)}`);
      seen.set(key, here);
    }
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        const parts = objects(screen && prop.expression.getText() === "screen.acts" ? screen : prop.expression);
        if (!parts.length) throw new Error(`No actions found at ${at(prop)}`);
        for (const part of parts) for (const [key, origin] of check(part, screen)) add(key, origin);
      } else if (prop.name && !ts.isComputedPropertyName(prop.name)) add(prop.name.text, prop);
      else throw new Error(`Cannot read action name at ${at(prop)}`);
    }
    return seen;
  }

  expect(screens.length).toBeGreaterThan(0);
  for (const obj of merged) {
    if (obj.properties.some(p => ts.isSpreadAssignment(p) && p.expression.getText() === "screen.acts")) {
      for (const screen of screens) check(obj, screen);
    } else check(obj);
  }
  expect(duplicates.sort()).toEqual([
    // Chat opens the chooser when no AI is selected and delegates to the usual menu otherwise.
    "chat.js who: chat/menus.js then chat.js",
    // People saves the signature and then resumes the invitation.
    "people/acts.js saveName: self/signature.js then people/acts.js"
  ]);
});
