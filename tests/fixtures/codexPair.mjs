// Loaded only by the test's two ACP workers. Keep the real route, adapter,
// recorder and signed request. Replace only the transport to the installed CLI.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
export { codexTrialRoute } from "../../dist/llm/providers/codexApp.js";

export async function resolve(specifier, context, next) {
  if (context.parentURL?.endsWith("/acp/acpStdioMain.js") && specifier.endsWith("/providers/codexApp.js"))
    return { url: import.meta.url, shortCircuit: true };
  return next(specifier, context);
}

export function codexTrialTransport(workspace) {
  return async request => {
    const messages = JSON.parse(request.body.toString("utf8")).messages;
    appendFileSync(join(workspace, "pair-transport.jsonl"), JSON.stringify(messages) + "\n");
    // Codex cannot guarantee an output token ceiling. While a request is in flight,
    // the default signed budget must hold the next request until usage arrives.
    await delay(2200);
    if (messages.at(-1).content.includes("Fictional incomplete reply.")) throw new Error("No complete answer in fixture.");
    const input = messages.at(-1).content;
    const text = input.includes("Fictional office electricity report.")
      ? "Electricity use fell by 15 kWh.\nEvidenceRef: evh:office_a_energy_use_may_june"
      : input.includes("Fictional empty reference list.") ? '{"content":"Third fictional draft.","evidenceRefs":[]}'
      : input.includes("Fictional nested reference list.") ? '{"content":"Fourth fictional draft.","evidenceRefs":[[],["office_b"]]}'
      : input.includes("Fictional item with a label.") ? "Fifth fictional draft.\nEvidenceRefs:\n- none\n- id: office_a"
      : input.includes("Fictional second item after punctuation.") ? "Sixth fictional draft.\nEvidenceRefs: none; id: office_b"
      : input.includes("Draft a notice.") ? "First fictional draft." : "Second fictional checklist.";
    const events = [
      { type: "thread.started", thread_id: "fixture" },
      { type: "turn.started" },
      { type: "item.completed", item: { type: "agent_message", id: "fixture", text } },
      { type: "turn.completed", usage: { input_tokens: 30, cached_input_tokens: 0, output_tokens: 8 } }
    ];
    return { status: 200, headers: { "content-type": "application/x-ndjson" },
      body: (async function* () { yield Buffer.from(events.map(row => JSON.stringify(row)).join("\n") + "\n"); })() };
  };
}
