import type { Command } from "commander";
import chalk from "chalk";
import { printTitledResult, unverifiedClaim, withClaimFields } from "./cli/claimOutput.js";
import type { ReasoningMemoryConsumer } from "./learning/reasoningMemory.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

/**
 * `amc memory`: maturity assessment and governed reasoning memory (moved out of cli.ts unchanged). HP-18 adds the
 * review gate: `retrieve --pending` lists items held from loading, `show <id>` prints the digest to review, and
 * `show <id> --accept|--reject <digest>` records a person's decision in a signed ledger row before the item loads
 * (accept) or loses its text (reject). `retrieve --record-existing` signs the one-time list of pre-gate items.
 */
export function registerMemoryCommands(program: Command, activeAgent: () => string | undefined): void {
  const memory = program.command("memory").description("Memory maturity assessment and management");
  memory.command("assess <agentId>").description("Full memory maturity assessment").option("--json", "JSON output").action(async (agentId: string, opts: { json?: boolean }) => {
    const { assessAgentMemory, formatAgentMemory } = await import("./score/agentMemory.js");
    const result = assessAgentMemory(process.cwd(), agentId); if (result.outcome !== "measured") process.exitCode = 1;
    const claim = result.outcome === "measured" ? unverifiedClaim("score:memoryMaturity", result.sampleSize, { evidenceRefs: [result.runId] }) : unverifiedClaim("score:memoryMaturity", 0);
    if (opts.json) console.log(escapeTerminalControls(JSON.stringify(withClaimFields(result, claim), null, 2))); else printTitledResult(formatAgentMemory(result), claim);
  });
  memory
    .command("writeback <episode>")
    .description("Write governed reasoning memory from an EpisodeRecord (held for review until accepted)")
    .option("--agent <agentId>", "agent ID (overrides global --agent)")
    .option("--consumer <csv>", "allowed consumers", "score,recommendation,fixer,studio")
    .option("--ttl-days <n>", "days until expiry", "90")
    .option("--review-days <n>", "days until review", "30")
    .option("--summary <text>", "override generated summary")
    .option("--json", "print JSON")
    .action(async (episode: string, opts: { agent?: string; consumer?: string; ttlDays?: string; reviewDays?: string; summary?: string; json?: boolean }) => {
      const { writeReasoningMemoryFromEpisode } = await import("./learning/reasoningMemory.js");
      const result = writeReasoningMemoryFromEpisode({
        workspace: process.cwd(),
        agentId: opts.agent ?? activeAgent(),
        episodeSelector: episode,
        allowedConsumers: (opts.consumer ?? "score,recommendation,fixer,studio")
          .split(",")
          .map((value) => value.trim())
          .filter((value) => value.length > 0) as ReasoningMemoryConsumer[],
        ttlDays: Number.parseInt(opts.ttlDays ?? "90", 10) || 90,
        reviewDays: Number.parseInt(opts.reviewDays ?? "30", 10) || 30,
        summaryOverride: opts.summary
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      for (const receipt of result.receipts) {
        const memory = receipt.memoryId ?? "none";
        console.log(`${receipt.decision}: ${memory} (${receipt.reason})`);
      }
    });
  memory
    .command("retrieve")
    .description("Retrieve active reasoning memory for a consumer, or list items waiting for review")
    .option("--agent <agentId>", "agent ID (overrides global --agent)")
    .option("--consumer <consumer>", "score|recommendation|fixer|studio", "studio")
    .option("--query <text>", "filter memory by text or evidence ref")
    .option("--limit <n>", "maximum items", "20")
    .option("--pending", "list items held from loading (waiting for review, unverified or unreadable), with the reason")
    .option("--record-existing", "one time, as a person: sign the list of items that were active before review was required, so they keep loading")
    .option("--json", "print JSON")
    .action(async (opts: { agent?: string; consumer?: string; query?: string; limit?: string; pending?: boolean; recordExisting?: boolean; json?: boolean }) => {
      if (opts.recordExisting) {
        const { recordExistingReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        try {
          const out = recordExistingReasoningMemory(process.cwd(), opts.agent ?? activeAgent());
          if (opts.json) console.log(JSON.stringify(out, null, 2));
          else console.log(chalk.green(`Signed the list of ${out.items.length} pre-gate memory item(s) (record ${out.auditEventId}).`));
        } catch (error) {
          console.error(chalk.red(toErrorMessage(error)));
          process.exit(1);
        }
        return;
      }
      if (opts.pending) {
        const { listHeldReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        const held = listHeldReasoningMemory(process.cwd(), opts.agent ?? activeAgent());
        if (opts.json) { console.log(JSON.stringify({ held }, null, 2)); return; }
        if (held.length === 0) console.log("No memory items are held from loading.");
        for (const row of held) {
          console.log(`${row.memoryId ?? row.file}: ${row.status}: ${row.reason}`);
          if (row.item) console.log(`  digest ${row.item.itemSha256}\n  ${oneLineText(row.item.summary, 200)}`);
        }
        return;
      }
      const { retrieveReasoningMemory } = await import("./learning/reasoningMemory.js");
      const result = retrieveReasoningMemory({
        workspace: process.cwd(),
        agentId: opts.agent ?? activeAgent(),
        consumer: (opts.consumer ?? "studio") as ReasoningMemoryConsumer,
        query: opts.query,
        limit: Math.max(1, Number.parseInt(opts.limit ?? "20", 10) || 20)
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      for (const item of result.items) {
        console.log(`${item.memoryId}: ${item.lessonType} confidence=${item.confidence.toFixed(2)} expires=${item.expiresAt}`);
        console.log(`  ${item.summary}`);
      }
    });
  memory
    .command("show <selector>")
    .description("Show one reasoning memory item, or accept or reject one held for review")
    .option("--agent <agentId>", "agent ID (overrides global --agent)")
    .option("--accept <digest>", "accept the pending item with this exact ID and the digest show printed: it loads from now on (signed record)")
    .option("--reject <digest>", "reject the pending item with this exact ID and the digest show printed: its text is removed (signed record)")
    .option("--json", "print JSON")
    .action(async (selector: string, opts: { agent?: string; accept?: string; reject?: string; json?: boolean }) => {
      const reviewed = opts.accept ?? opts.reject;
      if (reviewed !== undefined) {
        const { reviewReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        try {
          if (opts.accept !== undefined && opts.reject !== undefined) throw new Error("Choose --accept or --reject, not both.");
          const out = reviewReasoningMemory({ workspace: process.cwd(), agentId: opts.agent ?? activeAgent(), memoryId: selector,
            reviewedSha256: reviewed, decision: opts.accept !== undefined ? "accept" : "reject" });
          if (opts.json) console.log(JSON.stringify(out, null, 2));
          else console.log(chalk.green(`${out.item.memoryId}: ${out.item.status} (signed record ${out.auditEventId})`));
        } catch (error) {
          console.error(chalk.red(toErrorMessage(error)));
          process.exit(1);
        }
        return;
      }
      const { loadReasoningMemoryItem } = await import("./learning/reasoningMemory.js");
      const item = loadReasoningMemoryItem({
        workspace: process.cwd(),
        agentId: opts.agent ?? activeAgent(),
        selector
      });
      if (opts.json) {
        console.log(JSON.stringify(item, null, 2));
        return;
      }
      console.log(`${item.memoryId}: ${item.lessonType} ${item.status}`);
      console.log(`Digest: ${item.itemSha256}`);
      console.log(item.status === "pending" ? escapeTerminalControls(item.summary) : item.summary);
      console.log(`Evidence: ${item.evidenceRefs.map((ref) => ref.ref).join(", ")}`);
    });
}
