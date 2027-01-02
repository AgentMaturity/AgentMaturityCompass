import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { aiDestinations, type AiDeclaration } from "../../src/residency/allowedAis.js";
import { initDestinationRegistry } from "../../src/residency/destinationRegistry.js";
import { activateStorageFixturePlan, fixtureProfile } from "../helpers/activateStorageFixturePlan.js";
import { installFixtureStorage } from "../helpers/regulatedStorageFixture.js";
import { team, type Team } from "./a4Journey.js";

/** A local page list with the fixture's exact profile and storage scope. While its plan is `active`, a new AI needs two more people. */
export function aiReviewWorkspace(ais: AiDeclaration[] = [], active = true): Team {
  const people = team();
  const { workspace } = people;
  if (active) activateStorageFixturePlan(workspace);
  else installFixtureStorage(workspace, fixtureProfile());
  const path = ".amc/residency/a4-" + "a".repeat(64) + ".json";
  copyFileSync(join(workspace, "deployment-profile.json"), join(workspace, path));
  initDestinationRegistry(workspace, { schemaVersion: "amc.residency-destinations/v1",
    profile: { path, storageUrl: "https://workspace.invalid/evidence" },
    destinations: [{ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] },
      channels: ["storage"], region: { jurisdiction: "US", code: "local-sqlite" }, transferBasis: null }, ...aiDestinations(ais, "US", [], workspace)],
    rules: [{ ruleId: "a4-local-only", controlId: "L0-DAT-04", appliesTo: { dataClasses: ["customer_financial"], jurisdictions: ["US"] },
      allowedJurisdictions: ["US"], acceptsTransferBasis: false }]
  });
  return people;
}
