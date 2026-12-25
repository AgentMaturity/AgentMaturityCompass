/**
 * What a step with `run` does. On the page it is a request to a route that did this before, with its own checks: who may do it, and
 * whether the key store is open. In a terminal it is the same as a command of AMC. Afterwards the card is read again.
 */
import type { SurfaceStep } from "./card.js";

export type SurfaceRun = NonNullable<SurfaceStep["run"]>;
export interface SurfaceRunWay {
  /** The page sends this with POST. */
  readonly path: string; readonly body: Readonly<Record<string, string>>;
  /** What follows "amc" in a terminal, word by word. */
  readonly words: readonly string[];
  /** Who may do it on the page. */
  readonly may: readonly ("OWNER" | "OPERATOR")[];
  /** While it runs. */
  readonly doing: string;
}

const HERE = ["OWNER", "OPERATOR"] as const;
export const SURFACE_RUNS: Readonly<Record<SurfaceRun, (agentId: string) => SurfaceRunWay>> = {
  score: (agent) => ({ path: `/agents/${encodeURIComponent(agent)}/full-score`, body: {}, words: ["--agent", agent, "run", "--score-only"], may: HERE, doing: "AMC measures this agent. This can take two minutes." }),
  shield: (agent) => ({ path: "/assurance/run", body: { scopeType: "AGENT", scopeId: agent, pack: "all" }, words: ["assurance", "run", "--agent", agent, "--all"], may: HERE, doing: "AMC tries to trick this agent with made-up tasks. This can take some minutes." }),
  comply: () => ({ path: "/api/v1/compliance/init", body: {}, words: ["compliance", "init"], may: ["OWNER"], doing: "AMC fills in the lists of rules." }),
  passport: (agent) => ({ path: "/passport/create", body: { scopeType: "AGENT", scopeId: agent }, words: ["passport", "create", "--scope", "agent", "--id", agent, "--out", `${agent}.amcpass`], may: HERE, doing: "AMC makes the passport and signs it." })
};
