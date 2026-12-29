/**
 * Reads the card of one surface. Reading measures nothing, signs nothing, writes nothing (no audit row, no checkpoint, no key that
 * is taken over) and needs no passphrase, also inside Studio, where the key store is open.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withEphemeralHighWater } from "../keys/highWater.js";
import { SURFACES, type Surface, type SurfaceCard } from "./card.js";
import { readA4 } from "./read/a4.js";
import { readComply } from "./read/comply.js";
import { readEnforce } from "./read/enforce.js";
import { readFleet } from "./read/fleet.js";
import { lookAt, type Answer, type Look } from "./read/look.js";
import { readPassport } from "./read/passport.js";
import { readScore } from "./read/score.js";
import { readShield } from "./read/shield.js";
import { readVault } from "./read/vault.js";
import { readWatch } from "./read/watch.js";

export interface SurfaceQuestion {
  readonly workspace: string;
  readonly agentId: string;
  /** AI calls count only their own agent, also on Fleet and A4. */
  readonly ownAgentOnly?: boolean;
  /** "all": an owner or an auditor, or the person at the terminal of this computer. "counts": everybody else, a person without an
   *  account, and an AI. They get counts without names, addresses or the last step. */
  readonly sees: "all" | "counts";
  /** Who looks, as `browserPerson` or `terminalPerson` says it. Only for what this person set for themselves. Never for an AI. */
  readonly person?: string | null;
  /** The AI of the chat beside which the card stands. Shield tests this one. */
  readonly chatAi?: { readonly provider: string; readonly model: string };
  /** Whether this chat may send out helpers. Left out: nobody asks from a chat. */
  readonly helpers?: boolean;
}

const PAGES: Readonly<Record<Surface, (agent: string) => string>> = {
  score: (agent) => `./agent?agent=${agent}`, shield: (agent) => `./tune?agent=${agent}`, enforce: () => "./ai-rules",
  vault: () => "./trust", watch: (agent) => `./agent-runs?agent=${agent}`, comply: () => "./compliance", fleet: () => "./fleet",
  passport: () => "./passport", a4: () => "./a4"
};
const READERS: Readonly<Record<Surface, (look: Look) => Answer | Promise<Answer>>> = {
  score: readScore, shield: readShield, enforce: readEnforce, vault: readVault, watch: readWatch, comply: readComply, fleet: readFleet, passport: readPassport, a4: readA4
};
const NOT_SET: Answer = { state: "empty", brief: "Not set up yet", says: "AMC is not set up in this folder yet. Open a chat here, and AMC sets it up.", facts: [], steps: [{ label: "Open a chat", command: "chat" }], at: null };

async function read(surface: Surface, look: Look): Promise<SurfaceCard> {
  const page = PAGES[surface](encodeURIComponent(look.agentId));
  const answer = await (async (): Promise<Answer> => look.set ? READERS[surface](look) : NOT_SET)()
    .catch((): Answer => ({ state: "look", brief: "Cannot be read now", says: "AMC cannot read this now. Run amc doctor to see what is wrong.", facts: [], steps: [{ label: "Open the page", page }, { label: "See what is wrong", command: "doctor" }], at: null }));
  return { surface, agentId: look.agentId, ...answer, page };
}

/** What this computer remembers about the keys of a folder is checked as always, but in a copy, so that looking remembers nothing new. */
async function onlyLooking<T>(work: () => Promise<T>): Promise<T> {
  const copy = mkdtempSync(join(tmpdir(), "amc-look-"));
  try { return await withEphemeralHighWater(copy, work); } finally { rmSync(copy, { recursive: true, force: true }); }
}

export const surfaceCard = async (surface: Surface, question: SurfaceQuestion): Promise<SurfaceCard> => onlyLooking(() => read(surface, lookAt(question)));

/** All nine. What several of them need is read once. */
export async function surfaceCards(question: SurfaceQuestion): Promise<readonly SurfaceCard[]> {
  return onlyLooking(() => { const look = lookAt(question); return Promise.all(SURFACES.map((surface) => read(surface, look))); });
}
