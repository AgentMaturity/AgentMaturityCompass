/** Reads the card of one surface. Reading measures nothing, signs nothing, writes nothing and needs no passphrase. */
import { inspectUnifiedConfiguredSurfaces } from "../unified/unifiedSurfaceInspection.js";
import { SURFACE_WORDS, SURFACES, type Surface, type SurfaceCard } from "./card.js";

export interface SurfaceQuestion { readonly workspace: string; readonly agentId: string }

const PAGES: Readonly<Record<Surface, (agent: string) => string>> = {
  score: (agent) => `./agent?agent=${agent}`, shield: (agent) => `./tune?agent=${agent}`, enforce: (agent) => `./agent-rules?agent=${agent}`,
  vault: () => "./trust", watch: (agent) => `./agent-runs?agent=${agent}`, comply: () => "./compliance", fleet: () => "./fleet",
  passport: () => "./passport", a4: () => "./a4"
};

export async function surfaceCard(surface: Surface, { workspace, agentId }: SurfaceQuestion): Promise<SurfaceCard> {
  const found = (await inspectUnifiedConfiguredSurfaces({ workspace, agentId })).find(({ name }) => name === SURFACE_WORDS[surface].name);
  const page = PAGES[surface](encodeURIComponent(agentId));
  if (found === undefined) return { surface, agentId, state: "empty", brief: "Not measured yet", says: "AMC has nothing about this yet.", facts: [], steps: [{ label: "Open the page", page }], page, at: null };
  return { surface, agentId, state: found.status === "success" ? "good" : "look", brief: found.status === "success" ? "Fine" : "Look at it", says: found.summary,
    facts: [], steps: [{ label: "Open the page", page }], page, at: null };
}

export const surfaceCards = async (question: SurfaceQuestion): Promise<readonly SurfaceCard[]> => Promise.all(SURFACES.map((surface) => surfaceCard(surface, question)));
