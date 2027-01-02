import { isAbsolute, relative, resolve } from "node:path";

export function pathWithin(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function workspaceRelative(workspace: string, path: string): string {
  const rel = relative(resolve(workspace), resolve(path)).replaceAll("\\", "/");
  return rel.length === 0 ? "." : rel;
}

export function projectEnforceResourcePublicValue(value: unknown, workspace: string): unknown {
  const root = resolve(workspace);
  const project = (current: unknown): unknown => {
    if (typeof current === "string" && isAbsolute(current)) {
      return pathWithin(root, current) ? workspaceRelative(root, current) : "[redacted-path]";
    }
    if (Array.isArray(current)) {
      return current.map((entry) => project(entry));
    }
    if (current && typeof current === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(current as Record<string, unknown>)) {
        output[key] = key === "workspace" ? "." : project(nested);
      }
      return output;
    }
    return current;
  };
  return project(value);
}
