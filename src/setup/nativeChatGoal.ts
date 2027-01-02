import { goalCheckPlan } from "../autonomy/goalChecks.js";
import type { ChatCommandView } from "./chat-commands/command.js";

interface GoalHost {
  readonly workspace: string;
  readonly validation: Parameters<typeof goalCheckPlan>[0]["validation"];
  readonly verifyOnStop: boolean | undefined;
  /** Throws when the signed preset or the trust of the folder changed since the chat began. */
  readonly current: () => void;
  /** This chat asks a person before some steps. */
  readonly asks: () => boolean;
  /** The AI, the tools, the limits and the add-ons of this chat, as they count now. */
  readonly switches: () => readonly string[];
  readonly execute: (args: readonly string[], display: { readonly interactiveApprovals: boolean; readonly askUser: boolean; readonly stdin: string }) => Promise<{ readonly stdout: string }>;
}

/** What `/goal` (chat-commands/goal.ts) gets from the terminal chat: the checks that decide, and a run with the AI, the tools and the rules of this chat. */
export function goalParts(host: GoalHost): Pick<ChatCommandView, "checks" | "run"> {
  return {
    checks: () => goalCheckPlan({ workspace: host.workspace, ...(host.validation === undefined ? {} : { validation: host.validation }), ...(host.verifyOnStop === false ? { verifyOnStop: false } : {}) }),
    run: (flags, prompt) => {
      host.current();
      const asks = host.asks();
      return host.execute(["agent-loop", "run", ...host.switches(), ...(asks ? ["--interactive-approvals"] : []), "--interactive-ask-user", "--json", ...flags, "--", "-"],
        { interactiveApprovals: asks, askUser: true, stdin: prompt });
    }
  };
}
