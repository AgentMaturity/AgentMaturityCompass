/**
 * The tools that the finished Setup of an agent names. They are the most that a run of this agent gets, whoever starts it and from where:
 * `agentToolset` takes every other tool away, and Studio and the terminal say so before a chat begins. The signed list of the folder counts
 * as well, so a plan only takes away. The plan is read from its signed chain. One that does not check out gives no answer, and no tool starts.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { listValue } from "./spec/providerAnswer.js";
import { readA4Store } from "./a4Store.js";

/** What the record says about one Setup, in its order: it was carried out (with its answers), or its sign-off was given, refused or sent back with changes to make. */
type SetupEvent = { readonly kind: "STEP" | "GATE_CONSUMED" | "GATE_DECIDED" | "CHANGES_REQUESTED"; readonly setup: string | null };

export const setupEvents = (db: Ledger["db"], projectId: string): SetupEvent[] => db.prepare(`SELECT t.kind, r.spec_json AS setup FROM a4_transitions t
  LEFT JOIN a4_revisions r ON t.kind = 'STEP' AND r.project_id = t.project_id AND r.revision_no = t.revision_no
  LEFT JOIN a4_gates g ON t.kind <> 'STEP' AND g.gate_id = json_extract(t.body_json, '$.gateId')
  WHERE t.project_id = ? AND t.stage = 'assemble' AND (t.kind = 'STEP' AND json_extract(t.body_json, '$.to') = 'built' OR g.gate = 'completion'
    AND (t.kind IN ('GATE_CONSUMED', 'CHANGES_REQUESTED') OR t.kind = 'GATE_DECIDED' AND json_extract(t.body_json, '$.decision') = 'DENY')) ORDER BY t.seq`)
  .all(projectId) as SetupEvent[];

/** The answers of the last Setup that was carried out after its plan got a yes, and that nobody refused or sent back at its sign-off. */
export function finishedSetup(events: readonly SetupEvent[]): string | null {
  let before: string | null = null, last: string | null = null, refused = false;
  for (const { kind, setup } of events) {
    if (kind === "STEP") [before, last, refused] = [refused ? before : last, setup, false];
    else refused = kind !== "GATE_CONSUMED";
  }
  return refused ? before : last;
}

/** Null: an earlier plan, which let the agent use the folder without naming the tools. */
function toolsOf(setup: string): readonly string[] | null {
  const { session, answers = [] } = JSON.parse(setup) as { session?: { tools: string; toolNames?: string[] } | null; answers?: Array<{ questionId: string; value: unknown }> };
  if (session) return session.tools === "workspace" ? session.toolNames ?? null : [];
  // Another program runs this agent. A chat of AMC with it keeps to the same answers.
  const said = (id: string): unknown => answers.find(({ questionId }) => questionId === id)?.value, tools = said("tools");
  if (said("autonomy") !== "act_with_approval") return [];
  if (tools === undefined || (Array.isArray(tools) && tools.length === 0)) return null;
  return listValue(tools);
}

/** Null: no Setup of this agent was ever carried out, so the signed list of the folder counts alone. A Setup that was refused at its sign-off still limits. */
export function planTools(workspace: string, agentId: string): readonly string[] | null {
  if (!existsSync(join(workspace, ".amc", "evidence.sqlite"))) return null;
  const ledger = openLedger(workspace, { readonly: true });
  let read = "";
  try {
    const { db } = ledger;
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'a4_transitions'").get()) return null;
    return db.transaction(() => {
      // Both places that name the agent, so a row that somebody changed or took away is met by the check and not passed over. The newest first.
      const mine = db.prepare(`SELECT id FROM (SELECT project_id AS id FROM a4_projects WHERE agent_id = @agentId
        UNION SELECT project_id FROM a4_transitions WHERE seq = 0 AND json_extract(body_json, '$.agentId') = @agentId)
        ORDER BY (SELECT MIN(ts) FROM a4_transitions WHERE project_id = id) DESC`).all({ agentId }) as Array<{ id: string }>;
      for (const { id } of mine) {
        read = id;
        readA4Store(ledger).snapshot(id);
        const events = setupEvents(db, id), setup = finishedSetup(events) ?? events.filter(({ kind }) => kind === "STEP").at(-1)?.setup;
        if (setup) return toolsOf(setup);
      }
      return null;
    })();
  } catch (error) {
    const how = /^a4p_[0-9a-f]{32}$/.test(read) ? ` In a terminal, amc a4 verify ${read} says what is wrong.` : ""; // the command needs the number of the plan
    throw new Error(`AMC could not check the plan of this agent, so it gets no tools now.${how}`, { cause: error });
  } finally { ledger.close(); }
}

/** What a person reads where an agent has a Setup and no tool. */
export const ADVICE_ONLY = "The Setup of this agent gives it no tools. It gives advice only, so it opens no folder and no web page.";
export const OWN_LIST = "The Setup of this agent has its own list of tools, so tool programs stay out.";
