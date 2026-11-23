// The resolve half of pathsHook.mjs: any import that resolves to dist/managed/managedPaths.js is answered with the stub.
import { pathToFileURL } from "node:url";

let stubUrl;
export async function initialize(data) {
  stubUrl = pathToFileURL(data.stub).href;
}
export async function resolve(specifier, context, next) {
  const resolved = await next(specifier, context);
  return resolved.url.endsWith("/dist/managed/managedPaths.js") ? { ...resolved, url: stubUrl } : resolved;
}
