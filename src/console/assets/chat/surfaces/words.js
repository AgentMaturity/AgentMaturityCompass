// The eight products and A4 as the page of the chat names them. The names and the questions are those of
// src/surfaces/card.ts, which the server and the terminal use: they stand on the page before a card is read.
/** `also`: other words by which people look for it. `wonder`: what "Ask the AI about this" writes into the box. */
export const SURFACES = [
  { id: "score", icon: "gauge", name: "Score", asks: "How far is this agent?", short: "How good is it?", also: "test maturity level measure rating grade", wonder: "What should I do first to make this agent better?" },
  { id: "shield", icon: "shield", name: "Shield", asks: "Does it hold when somebody tries to trick it?", short: "Can it be tricked?", also: "test security attack injection red-team safety", wonder: "Which of these tricks matters most for this agent, and what can I do about it?" },
  { id: "enforce", icon: "lock", name: "Enforce", asks: "What may it do, and what does it ask first?", short: "What may it do?", also: "rules permissions allow policy guardrails", wonder: "Do these rules fit the work of this agent? What would you change?" },
  { id: "vault", icon: "key", name: "Vault", asks: "Where are the keys, and what stays closed?", short: "Where are my keys?", also: "secrets keys passwords credentials", wonder: "Is something missing here to keep my keys and secrets closed?" },
  { id: "watch", icon: "eye", name: "Watch", asks: "What did it do?", short: "What did it do?", also: "history monitor activity log trace observability", wonder: "What stands out in what this agent did?" },
  { id: "comply", icon: "scales", name: "Comply", asks: "Which rules of the law are answered?", short: "Which laws fit?", also: "audit law compliance eu-ai-act gdpr iso soc2", wonder: "Which of these points should I answer first, and what do I need for it?" },
  { id: "fleet", icon: "agents", name: "Fleet", asks: "What are all my agents doing?", short: "All my agents", also: "agents all overview", wonder: "Which of my agents needs me first?" },
  { id: "passport", icon: "passport", name: "Passport", asks: "What can I show to somebody else?", short: "Show it to others", also: "share certificate customer show", wonder: "How do I explain this passport to a customer?" },
  { id: "a4", icon: "build", name: "A4", asks: "Can AMC build an agent for this job?", short: "Make an agent", also: "build create make agent new", wonder: "I want an agent for a job. Ask me what you need to know to describe it well." }
];
export const surfaceOf = (id) => SURFACES.find((one) => one.id === id);

/** The mark on a tile, in words. */
export const STATES = { good: "Fine", look: "Look at it", empty: "Nothing yet" };

/** The card in plain lines, in the form that src/surfaces/card.ts gives an AI. */
export function textOf({ surface, agentId, says, facts, steps, at }) {
  const { name, asks } = surfaceOf(surface);
  return [`AMC ${name} · agent ${agentId}: ${asks}`, says, ...facts.map(({ label, value }) => `- ${label}: ${value}`),
    ...(at === null ? [] : [`Measured: ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`]),
    ...(steps.length === 0 ? [] : ["What a person can do next:", ...steps.map(({ label, command }) => `- ${label}${command ? ` (amc ${command})` : ""}`)])].join("\n");
}
