import { ON_DEVICE_MODEL, ON_DEVICE_ORIGIN, ON_DEVICE_PATH } from "../llm/providers/onDevice.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { DestinationRecordV1, DestinationRegistryV1 } from "./types.js";

// The reviewed destination names a specific installed model. A new model needs a new signed declaration.
const prefix = "a4-device-";
export const isDeviceDestination = (id: string) => id.startsWith(prefix);

export function localExampleDestination(jurisdiction: string): DestinationRecordV1 {
  return {
    destinationId: prefix + sha256Hex(ON_DEVICE_MODEL).slice(0, 24),
    match: { hosts: [new URL(ON_DEVICE_ORIGIN).hostname], pathPrefixes: [ON_DEVICE_PATH] },
    channels: ["provider"], region: { jurisdiction, code: "private-socket" }, transferBasis: null
  };
}

/** A manually configured network or loopback provider never qualifies as an installed model. */
export function reviewedDeviceModel(registry: DestinationRegistryV1, jurisdiction: string): string | null {
  const expected = canonicalize(localExampleDestination(jurisdiction));
  return registry.destinations.some(row => canonicalize(row) === expected) ? ON_DEVICE_MODEL : null;
}
