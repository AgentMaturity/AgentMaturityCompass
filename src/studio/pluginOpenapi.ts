import { flag, object, protectedEndpoints, text, type Endpoint, type Paths } from "./protectedOpenapi.js";

const name = { ...text, minLength: 1 };
const keyFile = { ...name, description: "Path to a local key file. Never put key material in the request." };
const invalid = { "400": { description: "Check the required fields and the local trust configuration." } };

export function pluginOperations(): Paths {
  const post = (path: string, summary: string, body: object, extras?: Partial<Endpoint>): Endpoint => ({
    method: "POST", path: "/plugins/" + path, summary, body, responses: invalid, ...extras
  });
  return protectedEndpoints("Plugin management", [
    { method: "POST", path: "/plugins/init", status: 201, summary: "Initialize local plugin management",
      data: object({ initialized: flag }) },
    { method: "GET", path: "/plugins/workspace-verify", summary: "Check the workspace plugin configuration" },
    { method: "GET", path: "/plugins/registries", summary: "List configured plugin registries" },
    post("pack", "Create a signed plugin package", object({ inputDir: name, keyPath: keyFile, outFile: name },
      ["inputDir", "keyPath", "outFile"]), { status: 201 }),
    post("print", "Inspect a plugin package with the local trust settings", object({ file: name }, ["file"])),
    post("registries-apply", "Apply registry settings to this workspace", object({ config: object({}) }, ["config"])),
    post("registry-fingerprint", "Calculate a registry public key fingerprint", object({ pubkeyPath: name }, ["pubkeyPath"]),
      { data: object({ fingerprint: text }, ["fingerprint"]) }),
    post("registry/init", "Initialize a local registry", object({ dir: name, registryId: text, registryName: text }, ["dir"]), { status: 201 }),
    post("registry/publish", "Add a package to a local registry", object({ dir: name, pluginFile: name,
      registryKeyPath: keyFile }, ["dir", "pluginFile", "registryKeyPath"]), { status: 201 }),
    post("registry/verify", "Check a registry against local trust settings", object({ dir: name }, ["dir"]),
      { description: "Trust anchors come from the workspace. Requests cannot supply replacement trust settings." }),
    post("search", "Search a plugin registry", object({ registry: name, query: text }, ["registry"])),
    post("upgrade", "Request an upgrade for an installed plugin", object({ registryId: name, pluginId: name,
      agentId: text, to: text }, ["registryId", "pluginId"])),
    post("remove", "Request removal of an installed plugin", object({ pluginId: name, agentId: text }, ["pluginId"])),
    post("execute", "Apply an approved plugin action", object({ approvalRequestId: name }, ["approvalRequestId"]),
      { description: "Use the request ID for the reviewed change. A request alone does not authorize execution." })
  ]);
}
