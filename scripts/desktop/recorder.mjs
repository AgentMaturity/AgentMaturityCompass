// Runs only in the app's sealed Resources folder. No workspace code determines how its recorder is identified.
import { createPublicKey } from "node:crypto";
import { lstatSync } from "node:fs";
import { getSigningKey } from "./runtime/node_modules/agent-maturity-compass/dist/keys/signingKeys.js";
import { signingKeyId } from "./runtime/node_modules/agent-maturity-compass/dist/keys/algorithmPolicy.js";
import { workspaceMonitorKey } from "./runtime/node_modules/agent-maturity-compass/dist/trust/monitorPin.js";
import { DESKTOP_SESSION_PROTOCOL, prepareNewDesktopSettings } from "./runtime/node_modules/agent-maturity-compass/dist/studio/studioSettings.js";

if (DESKTOP_SESSION_PROTOCOL !== "amc-studio-desktop/1") throw new Error("Incompatible desktop protocol.");
const workspace = process.cwd();
if (!lstatSync(".amc").isDirectory()) throw new Error("The workspace directory is missing or linked.");
const { fingerprint } = workspaceMonitorKey(workspace);
const publicKey = createPublicKey(getSigningKey(workspace, "ledger-row")).export({ type: "spki", format: "pem" });
if (signingKeyId(publicKey) !== fingerprint || !/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error("Recorder identity mismatch.");
if (process.argv[2] === "new") {
  // Only the first launch of a newly initialized workspace may publish defaults.
  await prepareNewDesktopSettings(workspace);
  process.stdout.write(fingerprint);
} else if (process.argv[2] !== "check" || process.env.AMC_EXPECTED_MONITOR_FINGERPRINT !== fingerprint) {
  throw new Error("Unknown recorder. No change to the trusted key.");
}
