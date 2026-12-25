import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDeploymentProfile } from "../../src/catalog/compiler/compile.js";
import { initDestinationRegistry } from "../../src/residency/destinationRegistry.js";

/** A signed fixture registry with one evidence store bound to the same profile as the compiled plan. */
export function installFixtureStorage(workspace: string, profile: unknown, options: { allowStub?: boolean } = {}) {
  const parsed = parseDeploymentProfile(profile);
  writeFileSync(join(workspace, "deployment-profile.json"), JSON.stringify(parsed));
  initDestinationRegistry(workspace, {
    schemaVersion: "amc.residency-destinations/v1",
    profile: { path: "deployment-profile.json", storageUrl: "https://storage.example.test/amc" },
    destinations: [{ destinationId: "fixture-storage", match: { hosts: ["storage.example.test"], pathPrefixes: ["/amc"] },
      channels: ["storage"], region: { jurisdiction: "US", code: "us-fixture" }, transferBasis: null },
      ...(options.allowStub ? [{ destinationId: "stub-provider", match: { hosts: ["stub.invalid"], pathPrefixes: ["/v1/messages"] },
        channels: ["provider" as const], region: { jurisdiction: "US", code: "us-fixture" }, transferBasis: null }] : [])],
    rules: [{ ruleId: "fixture-storage-us", controlId: "L0-DAT-04",
      appliesTo: { dataClasses: ["customer_financial"], jurisdictions: ["US"] },
      allowedJurisdictions: ["US"], acceptsTransferBasis: false }]
  });
  return parsed;
}
