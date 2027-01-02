import { z } from "zod";
import { USER_ROLES } from "./roles.js";
import type { UserRecord } from "./userSchema.js";

const key = (value: string) => value.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase();
const reserved = new Set(["amc", ...USER_ROLES.map(key)]);
const printedName = z.string().max(256).refine(name => /\p{L}/u.test(name) &&
  !/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u.test(name) && !reserved.has(key(name)))
  .transform(name => name.trim().normalize("NFC")).pipe(z.string().min(1).max(256));

export const nameRequest = z.strictObject({ fullName: printedName });
export const accountRequest = z.strictObject({ username: z.string().min(1), password: z.string().min(1),
  roles: z.array(z.string()).min(1), fullName: z.string().optional(), endsTs: z.number().int().optional() });

export class NameConflict extends Error {
  constructor(message = "Someone already uses this name. Choose another one.") { super(message); }
}
export class InvalidName extends Error {
  constructor() { super("Use your name, up to 256 characters. Leave out hidden marks and role names."); }
}

/** Only new names are checked. Older signed accounts must still open unchanged. */
export function checkNames(users: readonly UserRecord[], username: string, fullName?: string, ownId?: string): string | undefined {
  const parsed = printedName.optional().safeParse(fullName);
  if (!parsed.success) throw new InvalidName();
  const login = key(username), printed = parsed.data && key(parsed.data);
  for (const other of users) {
    if (other.userId === ownId) continue;
    const names = [key(other.username), other.fullName && key(other.fullName)];
    if (names.includes(login) || (printed && names.includes(printed))) throw new NameConflict();
  }
  return parsed.data;
}
