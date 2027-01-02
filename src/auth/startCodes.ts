import { randomBytes } from "node:crypto";
import { z } from "zod";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { secretEquals } from "../utils/secretEquals.js";
import { canonicalize } from "../utils/json.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { verifySessionCredentialSignature } from "./sessionCredentialSignature.js";
import { firstPerson } from "./firstPerson.js";
import { listUsers } from "./authApi.js";
import { endThisComputerSessions } from "./sessionRecords.js";
import type { UserRecord } from "./userSchema.js";

const record = z.strictObject({
  v: z.literal(1), kind: z.literal("amc/start-code/v1"), purpose: z.enum(["chat","owner"]),
  digest: z.string().length(64), issued: z.number().int(), userId: z.string().min(1), signature: z.string().optional()
});
type Purpose = "chat" | "owner";
const directory = ".amc/studio/start-codes";

function locked<T>(workspace: string, purpose: Purpose, run: (path: string) => T): T {
  return withControlFileLock({ root: ensureContainedDir(workspace, directory), name: purpose,
    operation: () => run(directory + "/" + purpose + ".json") });
}

function linkDigest(person: UserRecord, code: string): string {
  // Naming keeps the id. Even a link made in the very same millisecond belongs to the earlier identity.
  return sha256Hex(person.namedTs === undefined ? code : JSON.stringify([person.namedTs, person.passwordChangedTs, code]));
}

/** With a second account in the workspace the terminal cannot tell who sits there, so everybody signs in. So does a person whose password somebody else made: the page then asks for an own one. */
export function startPerson(workspace: string, purpose: Purpose): UserRecord | undefined {
  const users = listUsers(workspace), active = users.filter(user => user.status === "ACTIVE");
  return firstPerson(users) ?? (purpose === "chat" && active.length === 1
    ? active.find(user => user.namedTs !== undefined && user.passwordFrom === undefined && user.roles.includes("OWNER")) : undefined);
}

/** What opens an account carries the signature of this workspace: a file that another program writes opens nothing. */
const mustBeSigned = (purpose: Purpose, person: UserRecord): boolean => purpose === "owner" || person.namedTs !== undefined;

export async function issueStartCode(workspace: string, purpose: Purpose): Promise<string> {
  const person = startPerson(workspace, purpose);
  if (!person) throw new Error("Sign in to this workspace with your account.");
  const code = randomBytes(24).toString("base64url");
  const data = { v: 1, kind: "amc/start-code/v1", purpose, digest: linkDigest(person, code), issued: Date.now(), userId: person.userId };
  const signed = mustBeSigned(purpose, person) ? await signWithPurposeKey(workspace, "session", Buffer.from(canonicalize(data))) : null;
  return locked(workspace, purpose, path => {
    if (startPerson(workspace, purpose)?.userId !== person.userId) throw new Error("The account changed. Start again.");
    if (purpose === "chat") endThisComputerSessions(workspace);
    writeContained(workspace, path, JSON.stringify({ ...data, signature: signed?.signature.toString("base64") }), 0o600);
    return code;
  });
}

/** Finish while holding the same lock as issuance. A new link wins even during a signing wait. */
export function takeStartCode(workspace: string, purpose: Purpose, code: string, consume = true): UserRecord | null {
  try {
    return locked(workspace, purpose, path => {
      const raw = readContainedOrNull(workspace, path, 2048);
      if (!raw) return null;
      const { signature, ...data } = record.parse(JSON.parse(raw.toString("utf8")));
      const age = Date.now() - data.issued;
      if (data.purpose !== purpose || age < 0 || age >= 600000) return null;
      const person = startPerson(workspace, purpose);
      if (!person || (mustBeSigned(purpose, person) && (!signature || !verifySessionCredentialSignature(workspace,
        Buffer.from(canonicalize(data)), Buffer.from(signature, "base64"))))) return null;
      if (!secretEquals(data.digest, linkDigest(person, code)) || person.userId !== data.userId || data.issued < (person.passwordChangedTs ?? 0)) return null;
      if (consume) writeContained(workspace, path, "{}", 0o600);
      return person;
    });
  } catch { return null; }
}
