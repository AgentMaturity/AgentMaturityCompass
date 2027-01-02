import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod";
import { assertOwnerOnly } from "../../credentials/credentialsFilePermissions.js";
import { ensureCredentialsDirectory, writeCredentialsFileAtomic } from "../../credentials/credentialsFileWriter.js";
import { resolveCredentialsPaths } from "../../credentials/credentialsPaths.js";
import { sha256Hex } from "../../utils/hash.js";

export const issuedClientId = z.string().regex(/^[A-Za-z0-9_.-]{1,256}$/).refine(id => id !== "dynamic_agent_client");
const registration = z.strictObject({ clientId: issuedClientId, subjectHash: z.string().regex(/^[0-9a-f]{64}$/) });
export type Registration = z.infer<typeof registration>;
const hostId = z.string().regex(/^urn:uuid:[0-9a-f-]{36}$/);

function metadata(path: string): unknown {
  try {
    const stats = lstatSync(path);
    if (!stats.isFile() || stats.size > 2048 || stats.nlink !== 1) throw new Error("Invalid registration file");
    assertOwnerOnly({ path, stats, kind: "file" });
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Only non-secret registration metadata goes in this file. Never put credentials in project-controlled state. */
export function registrationFor(workspace: string, principal: string) {
  const home = resolveCredentialsPaths({ projectDir: null }).homeDir;
  const root = realpathSync(workspace);
  ensureCredentialsDirectory(home);
  const outside = relative(root, realpathSync(home));
  if (!isAbsolute(outside) && outside !== ".." && !outside.startsWith(".." + sep)) throw new Error("Choose an operator home outside the workspace.");
  const directory = join(home, "chatgpt");
  ensureCredentialsDirectory(directory);
  const dir = lstatSync(directory);
  if (!dir.isDirectory()) throw new Error("Invalid operator directory");
  assertOwnerOnly({ path: directory, stats: dir, kind: "directory" });
  const path = join(directory, "host.json");
  if (metadata(path) === undefined) {
    try {
      writeFileSync(path, JSON.stringify("urn:uuid:" + randomUUID()), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const file = join(directory, sha256Hex(JSON.stringify([root, principal])) + ".json");
  return {
    host: hostId.parse(metadata(path)),
    saved: registration.optional().parse(metadata(file) ?? undefined),
    forget() { writeCredentialsFileAtomic(file, "null"); },
    save(value: Registration) { writeCredentialsFileAtomic(file, JSON.stringify(registration.parse(value))); }
  };
}
