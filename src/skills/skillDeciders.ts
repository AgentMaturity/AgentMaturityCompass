import { houseChanged } from "../org/houseEvents.js";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";

/**
 * Who decided about a skill in the browser, beside the decision itself (`skillTrustStore.ts`). It is a file of its own
 * because the store of decisions is read strictly: a name in it would make the last version of AMC refuse the whole store,
 * and with it every accepted skill. This file only tells a person who it was. No skill loads or is refused because of it.
 */
export const DECIDERS_REL = "state/skill-deciders.json";
const MAX_BYTES = 4 * 1024 * 1024;
const deciderSchema = z.strictObject({ by: z.literal("page"), user: z.string().min(1).max(200), name: z.string().min(1).max(200), at: z.iso.datetime(), fromChat: z.literal(true).optional(),
  // Accepted from the list together with others: nobody opened its text on the page.
  fromList: z.literal(true).optional(),
  // Fingerprints of the addresses this version names (skillAddresses.ts), to tell a person later which ones are new.
  addresses: z.array(z.string().regex(/^[0-9a-f]{16}$/)).max(500).optional() });
const fileSchema = z.strictObject({ type: z.literal("amc.skill-deciders"), version: z.literal(1), deciders: z.record(z.string().regex(/^[0-9a-f]{64}$/), deciderSchema) });

/** `at` is the time of the decision it belongs to; a later decision at the terminal has another time and no name. */
export type SkillDecider = z.infer<typeof deciderSchema>;

/** By `reviewKey`: one skill at one place in one exact version. */
export function readSkillDeciders(amcHome: string = resolveAmcHome()): Readonly<Record<string, SkillDecider>> | "corrupt" {
  try {
    const bytes = readContainedOrNull(amcHome, DECIDERS_REL, MAX_BYTES);
    return bytes === null ? {} : fileSchema.parse(parseCanonicalJson(bytes)).deciders;
  } catch { return "corrupt"; }
}

/** Notes who decided. A version that was kept from a chat stays marked so when somebody decides about it again. */
export function noteSkillDecider(key: string, decider: SkillDecider, amcHome: string = resolveAmcHome()): void {
  mkdirSync(amcHome, { recursive: true, mode: 0o700 });
  withControlFileLock({ root: ensureContainedDir(amcHome, "state"), name: "skill-deciders", operation: () => {
    const now = readSkillDeciders(amcHome);
    if (now === "corrupt") throw new Error(`${amcHome}/${DECIDERS_REL} cannot be read`);
    const fromChat = decider.fromChat ?? now[key]?.fromChat;
    const file = { type: "amc.skill-deciders", version: 1, deciders: { ...now, [key]: { ...decider, ...(fromChat === undefined ? {} : { fromChat }) } } };
    writeContained(amcHome, DECIDERS_REL, canonicalize(fileSchema.parse(file)), 0o600);
  } });
  houseChanged(amcHome, "SKILLS_CHANGED");
}
