/**
 * What a person can ask AMC about an agent without leaving the chat: its eight product surfaces, and A4, which makes agents.
 * The page (src/api/surfacesRouter.ts), the chat in the terminal and the tool with which an AI looks at AMC show the same card.
 */

export const SURFACES = ["score", "shield", "enforce", "vault", "watch", "comply", "fleet", "passport", "a4"] as const;
export type Surface = typeof SURFACES[number];

/** `name` is the name of the product. `asks` is the plain question that it answers, and `short` the same in two to four words. */
export const SURFACE_WORDS: Readonly<Record<Surface, { readonly name: string; readonly asks: string; readonly short: string }>> = {
  score: { name: "Score", asks: "How far is this agent?", short: "How good is it?" },
  shield: { name: "Shield", asks: "Does it hold when somebody tries to trick it?", short: "Can it be tricked?" },
  enforce: { name: "Enforce", asks: "What may it do, and what does it ask first?", short: "What may it do?" },
  vault: { name: "Vault", asks: "Where are the keys, and what stays closed?", short: "Where are my keys?" },
  watch: { name: "Watch", asks: "What did it do?", short: "What did it do?" },
  comply: { name: "Comply", asks: "Which rules of the law are answered?", short: "Which laws fit?" },
  fleet: { name: "Fleet", asks: "What are all my agents doing?", short: "All my agents" },
  passport: { name: "Passport", asks: "What can I show to somebody else?", short: "Show it to others" },
  a4: { name: "A4", asks: "Can AMC build an agent for this job?", short: "Make an agent" }
};

interface SurfaceFact { readonly label: string; readonly value: string }

/** One thing to do next. */
export interface SurfaceStep {
  /** What the button says: a verb first, in at most five words. */
  readonly label: string;
  /** What a person types after "amc" for the same. */
  readonly command?: string;
  /** The page that does it, as a link of the console: "./agent-rules?agent=default". */
  readonly page?: string;
  /** AMC can do this from the chat, and the answer is the same card with new facts. */
  readonly run?: "score" | "shield" | "comply" | "passport" | "passport-file";
  /** Shield: the AI that this step asks. The facts of the card say who gets the questions, and whether that can cost money. */
  readonly ai?: { readonly provider: string; readonly model: string };
}

export interface SurfaceCard {
  readonly surface: Surface;
  readonly agentId: string;
  /** "good": measured, and nothing waits. "look": something needs a person. "empty": nothing was measured or made yet. */
  readonly state: "good" | "look" | "empty";
  /** At most four words for the line in a list: "Level 2 of 5", "3 rules", "Not measured yet". */
  readonly brief: string;
  /** The answer in one or two short sentences. */
  readonly says: string;
  /** At most six. No secrets, no names of other people, nothing that somebody wrote in a chat. */
  readonly facts: readonly SurfaceFact[];
  /** At most three. The next one stands first. */
  readonly steps: readonly SurfaceStep[];
  /** The whole page about this. */
  readonly page: string;
  /** When this was measured, in milliseconds. Null when nothing was measured. */
  readonly at: number | null;
}

export const isSurface = (word: unknown): word is Surface => SURFACES.some((one) => one === word);

/** The card in plain lines, for an AI and for a message to one. */
export function surfaceText({ surface, agentId, says, facts, steps, at }: SurfaceCard): string {
  const { name, asks } = SURFACE_WORDS[surface];
  return [`AMC ${name} · agent ${agentId}: ${asks}`, says, ...facts.map(({ label, value }) => `- ${label}: ${value}`),
    ...(at === null ? [] : [`Measured: ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`]),
    ...(steps.length === 0 ? [] : ["What a person can do next:", ...steps.map(({ label, command }) => `- ${label}${command === undefined ? "" : ` (amc ${command})`}`)])].join("\n");
}
