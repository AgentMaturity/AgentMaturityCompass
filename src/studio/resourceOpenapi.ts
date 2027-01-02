import { flag, object, protectedEndpoints, text, type Endpoint, type Paths } from "./protectedOpenapi.js";

const selector = { ...text, minLength: 1, pattern: "\\S" };
const origin = { agentId: selector, manifestPath: selector };
const target = { ...origin, resource: selector };
const restore = {
  ...object({ ...target, apply: { ...flag, default: false }, includeImmutable: flag,
    confirmManifestId: { ...text, pattern: "^enforce-resources-[a-f0-9]{16}$" } }),
  additionalProperties: false,
  if: { properties: { apply: { const: true } }, required: ["apply"] },
  then: { required: ["confirmManifestId"] }
};
const blocked = { "409": { description: "The resource check blocked this request or the manifest failed verification." } };
const invalid = { "400": { description: "Check the resource selector and confirmation fields." } };
const responses = { ...blocked, "404": { description: "The requested resource or manifest is unavailable." } };

export function resourceOperations(): Paths {
  const base = "/enforce/resources";
  const read = (suffix: string, summary: string, extra?: Partial<Endpoint>): Endpoint => ({
    method: "GET", path: base + suffix, summary, query: origin, responses, ...extra
  });
  const inspected = { query: target, requiredQuery: ["resource"], responses: { ...invalid, ...responses } };
  return protectedEndpoints("Workspace resources", [
    read("", "List resources in the selected manifest"),
    read("/contract", "Read the resource lifecycle contract", { query: {}, responses: {} }),
    read("/manifest", "Read the manifest after checking its signature"),
    read("/history", "Review manifest history for an agent", { query: { agentId: selector }, responses: {} }),
    read("/diff", "Compare recorded resources with the current workspace"),
    read("/validate", "Check whether the resource configuration is valid"),
    read("/propose", "Preview proposed resource changes"),
    read("/evaluate", "Check whether the proposed changes may proceed"),
    read("/inspect", "Inspect a resource by its selector", inspected),
    read("/get", "Read a resource by its selector", inspected),
    { method: "POST", path: base + "/snapshot", summary: "Write a resource manifest and rollback bundle",
      bodyOptional: true, body: { ...object({ agentId: selector }), additionalProperties: false }, status: 201, responses: invalid },
    { method: "POST", path: base + "/restore", summary: "Preview or confirm a resource restore",
      description: "Start with apply omitted or false. Review the preview. To change files, send apply true and the exact targetManifestId from that preview as confirmManifestId. A mismatch prevents the write.",
      bodyOptional: true, body: restore, responses: { ...invalid, ...blocked } },
    { method: "POST", path: "/enforce/formal/tla-spec", summary: "Generate the TLA+ specification as text",
      description: "Generating a specification does not check the model.", data: object({ spec: text }, ["spec"]) }
  ]);
}
