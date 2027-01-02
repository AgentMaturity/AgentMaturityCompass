/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { generateContractTests, observedAepActionEventOpenApiSchema, validateContractTest } from "../../src/setup/integrationScaffold.js";
import { chatSetupDeps } from "../../src/setup/nativeChatSetupIo.js";

const LOADED_MS = 120_000;
const roots: string[] = [];
const folder = (prefix: string) => { const path = mkdtempSync(join(tmpdir(), prefix)); roots.push(path); return path; };
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a custom credential is stored locally without claiming a company tested it", async () => {
  const workspace = folder("chat-setup-");
  const credentialsFile = join(workspace, "credentials.yaml");
  vi.stubEnv("AMC_CREDENTIALS_FILE", credentialsFile);
  const log = vi.fn();
  const value = randomUUID();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const stored = await chatSetupDeps({ log }).storeCredential({ ref: "CUSTOM_FIXTURE_TOKEN", value,
    options: { workspace, credentialsFile } });
  expect(stored).toBe(credentialsFile);
  expect(readFileSync(stored, "utf8")).toContain("aes-256-gcm");
  expect(readFileSync(stored, "utf8")).not.toContain(value);
  expect(log).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}, LOADED_MS);

test("contract checks distinguish missing values from false, zero and incorrectly typed fields", () => {
  const contract = { ...generateContractTests().tests[0]!, expectedStatus: 200, requiredFields: [],
    validators: [
      { field: "ready", rule: "type_boolean" as const }, { field: "count", rule: "type_number" as const },
      { field: "name", rule: "type_string" as const }, { field: "id", rule: "exists" as const }
    ] };
  expect(validateContractTest(contract, { status: 200, body: { ready: false, count: 0, name: "sample", id: 0 } }).passed).toBe(true);
  expect(validateContractTest(contract, { status: 200, body: { ready: 0, count: "0", name: false } }).validationErrors)
    .toEqual(["ready: not a boolean", "count: not a number", "name: not a string", "id: does not exist"]);
  expect(observedAepActionEventOpenApiSchema("openapi-3.0")).toMatchObject({
    properties: { extensions: { propertyNames: { type: "string", pattern: "^x-[a-z0-9][a-z0-9._-]*$" } } }
  });
});
