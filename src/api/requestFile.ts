import { realpathSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { registryKeysFolder } from "../registry/staticRegistry.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { containedPath, physicalPathWithMissingSuffix, REQUEST_FILE_REFUSED } from "../utils/pathSafety.js";

/**
 * What a route does with the file: `check` answers a verdict about it, `content` lets what is in it out again (a package, an
 * import, a stored candidate), `write` makes it.
 */
export type RequestFileUse = "check" | "content" | "write";

/** AMC's own folder holds keys, sign-ins and signed records. A request writes there only where packages, exports and proofs are kept. */
const OWN_EXPORTS = /^\.amc\/(?:.+\/)?(?:bundles|exports|outbox|proofs)\//;

/**
 * The full path of a file or folder that a request names, looked up from the workspace folder. A request reaches only the
 * workspace, whatever the name looks like and wherever a link leads: a place outside, AMC's own folder and files that hold
 * keys are refused with one sentence, which every route answers with 400.
 */
export function requestFile(workspace: string, named: string, use: RequestFileUse): string {
  const root = realpathSync(workspace);
  let inside: string;
  try {
    inside = relative(root, containedPath(root, "the workspace", physicalPathWithMissingSuffix(resolve(workspace, named)))).split(sep).join("/");
  } catch {
    throw new Error(REQUEST_FILE_REFUSED); // outside, the workspace itself, a dangling link or a name that no file can have
  }
  const closed = isClosedPath(inside) || isClosedPath(`${inside}/any`); // a folder is as closed as what lies in it
  if (use !== "check" && closed && !(use === "write" && OWN_EXPORTS.test(`${inside}/`))) throw new Error(REQUEST_FILE_REFUSED);
  return resolve(workspace, named);
}

/** `requestFile` for a field that may be left out. */
export function optionalRequestFile(workspace: string, named: string | undefined, use: RequestFileUse): string | undefined {
  return named === undefined ? undefined : requestFile(workspace, named, use);
}

/** The key that signs a registry's list: a file of the workspace, or one that AMC itself keeps for a registry it made. */
export function requestRegistryKey(workspace: string, named: string): string {
  const place = resolve(workspace, named);
  try {
    if (dirname(physicalPathWithMissingSuffix(place)) === realpathSync(registryKeysFolder())) return place;
  } catch {
    // No such folder yet, or a name that no file can have: requestFile decides.
  }
  return requestFile(workspace, named, "check");
}
