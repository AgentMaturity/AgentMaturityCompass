import type { Command } from "commander";
import chalk from "chalk";
import { printTitledResult, unverifiedClaim, withClaimFields } from "./cli/claimOutput.js";
import type { ReasoningMemoryConsumer } from "./learning/reasoningMemory.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

/**
 * `amc memory`: maturity assessment and governed reasoning memory (moved out of cli.ts unchanged). HP-18 adds the
 * review gate: `retrieve --pending` lists items waiting for review, and `show <id> --accept|--reject` records a
 * person's decision in a signed ledger row before the item loads (accept) or loses its text (reject).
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
    .option("--pending", "list items held for review (never retrieved until accepted with amc memory show <id> --accept)")
    .option("--json", "print JSON")
    .action(async (opts: { agent?: string; consumer?: string; query?: string; limit?: string; pending?: boolean; json?: boolean }) => {
      if (opts.pending) {
        const { listPendingReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        const pending = listPendingReasoningMemory(process.cwd(), opts.agent ?? activeAgent());
        if (opts.json) { console.log(JSON.stringify({ pending }, null, 2)); return; }
        if (pending.length === 0) console.log("No memory items are waiting for review.");
        for (const item of pending) console.log(`${item.memoryId}: ${item.lessonType} written ${item.createdAt}\n  ${oneLineText(item.summary, 200)}`);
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
    .option("--accept", "accept a pending item by its exact ID: it loads from now on (signed record of your decision)")
    .option("--reject", "reject a pending item by its exact ID: its text is removed and it never loads (signed record)")
    .option("--json", "print JSON")
    .action(async (selector: string, opts: { agent?: string; accept?: boolean; reject?: boolean; json?: boolean }) => {
      if (opts.accept || opts.reject) {
        const { reviewReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        try {
          if (opts.accept && opts.reject) throw new Error("Choose --accept or --reject, not both.");
          const out = reviewReasoningMemory({ workspace: process.cwd(), agentId: opts.agent ?? activeAgent(), memoryId: selector, decision: opts.accept ? "accept" : "reject" });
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
      console.log(item.status === "pending" ? escapeTerminalControls(item.summary) : item.summary);
      console.log(`Evidence: ${item.evidenceRefs.map((ref) => ref.ref).join(", ")}`);
    });
}
