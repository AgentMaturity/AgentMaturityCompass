/**
 * Reads the card of one surface. Reading measures nothing, signs nothing, writes nothing (no audit row, no checkpoint, no key that
 * is taken over) and needs no passphrase, also inside Studio, where the key store is open.
 */
import { SURFACES, type Surface, type SurfaceCard } from "./card.js";

export interface SurfaceQuestion {
  readonly workspace: string;
  readonly agentId: string;
  /** "all": an owner or an auditor, or the person at the terminal of this computer. "counts": everybody else, a person without an
   *  account, and an AI. They get numbers and names of agents, not the last thing that somebody did and no web sites. */
  readonly sees: "all" | "counts";
}

const PAGES: Readonly<Record<Surface, (agent: string) => string>> = {
  score: (agent) => `./agent?agent=${agent}`, shield: (agent) => `./tune?agent=${agent}`, enforce: (agent) => `./agent-rules?agent=${agent}`,
  vault: () => "./trust", watch: (agent) => `./agent-runs?agent=${agent}`, comply: () => "./compliance", fleet: () => "./fleet",
  passport: () => "./passport", a4: () => "./a4"
};

export async function surfaceCard(surface: Surface, { agentId }: SurfaceQuestion): Promise<SurfaceCard> {
  const page = PAGES[surface](encodeURIComponent(agentId));
  return { surface, agentId, state: "empty", brief: "Not measured yet", says: "AMC has nothing about this yet.", facts: [], steps: [{ label: "Open the page", page }], page, at: null };
}

export const surfaceCards = async (question: SurfaceQuestion): Promise<readonly SurfaceCard[]> => Promise.all(SURFACES.map((surface) => surfaceCard(surface, question)));
