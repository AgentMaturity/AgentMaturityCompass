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
// HP-18: every field below comes from an item file someone may have planted, so IDs and digests print only in the
// shape AMC writes and every other string goes through the terminal escaping helpers. --json output goes through
// `json`: JSON.stringify escapes C0 controls but not DEL, C1 or bidi marks, and escapeTerminalControls writes those as
// \uXXXX, which is a valid escape inside a JSON string (they never occur outside one), so the JSON stays valid.
const INVALID = "(invalid)";
const id = (value: unknown) => typeof value === "string" && /^mem_[a-f0-9]{16}$/.test(value) ? value : INVALID;
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : INVALID;
const text = (value: unknown, max = 256) => oneLineText(typeof value === "string" ? value : JSON.stringify(value ?? null) ?? "", max);
const json = (value: unknown) => escapeTerminalControls(JSON.stringify(value, null, 2));
const full = (value: unknown) => escapeTerminalControls(typeof value === "string" ? value : JSON.stringify(value ?? null) ?? "");
// Item text never starts a line of its own: one-line fields are JSON-encoded (no raw newline), and multi-line text is quoted under a fixed prefix.
const field = (value: unknown) => escapeTerminalControls(JSON.stringify(value ?? null) ?? "null");
const quoted = (value: unknown) => full(value).split(/\r\n|\r|\n/).map(line => `  | ${line}`).join("\n");
const failWith = (error: unknown): never => { console.error(chalk.red(text(toErrorMessage(error), 2000))); process.exit(1); };

export function registerMemoryCommands(program: Command, activeAgent: () => string | undefined): void {
  const memory = program.command("memory").description("Memory maturity assessment and management");
  memory.command("assess <agentId>").description("Full memory maturity assessment").option("--json", "JSON output").action(async (agentId: string, opts: { json?: boolean }) => {
    const { assessAgentMemory, formatAgentMemory } = await import("./score/agentMemory.js");
    const result = assessAgentMemory(process.cwd(), agentId); if (result.outcome !== "measured") process.exitCode = 1;
    const claim = result.outcome === "measured" ? unverifiedClaim("score:memoryMaturity", result.sampleSize, { evidenceRefs: [result.runId] }) : unverifiedClaim("score:memoryMaturity", 0);
    if (opts.json) console.log(json(withClaimFields(result, claim))); else printTitledResult(formatAgentMemory(result), claim);
  });
  memory
    .command("writeback <episode>")
    .description("Write governed reasoning memory from an EpisodeRecord (held for review until accepted)")
    .option("--agent <agentId>", "agent ID (overrides global --agent)")
    .option("--consumer <csv>", "allowed consumers. Add native only for summaries the agent may recall after review", "score,recommendation,fixer,studio")
    .option("--ttl-days <n>", "days until expiry (default: the days set for this agent, or 90)")
    .option("--review-days <n>", "days until review (default: the days set for this agent, or 30)")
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
        ttlDays: Number.parseInt(opts.ttlDays ?? "", 10) || undefined,
        reviewDays: Number.parseInt(opts.reviewDays ?? "", 10) || undefined,
        summaryOverride: opts.summary
      });
      if (opts.json) {
        console.log(json(result));
        return;
      }
      for (const receipt of result.receipts) {
        console.log(`${text(receipt.decision)}: ${receipt.memoryId === null ? "none" : id(receipt.memoryId)} (${text(receipt.reason, 1000)})`);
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
    .option("--rebuild-native", "rebuild native.md from current signed individual reviews without granting access")
    .option("--record-existing [listSha256]", "one time, as a person: print the items written before review was required; with the list digest it printed, sign that list so they keep loading")
    .option("--session-token-file <file>", "with --record-existing <listSha256>: owner sign-in from amc approvals login, instead of typing the vault passphrase")
    .option("--json", "print JSON")
    .action(async (opts: { agent?: string; consumer?: string; query?: string; limit?: string; pending?: boolean; rebuildNative?: boolean; recordExisting?: boolean | string; json?: boolean; sessionTokenFile?: string }) => {
      if (opts.rebuildNative) {
        if (opts.pending || opts.recordExisting !== undefined) throw new Error("Run --rebuild-native separately from a review or listing.");
        const { chosenAgentId } = await import("./fleet/chosenAgent.js");
        const { resolveAgentId } = await import("./fleet/paths.js");
        const { refreshNativeMemory } = await import("./learning/nativeMemory.js");
        const agentId = resolveAgentId(process.cwd(), chosenAgentId(process.cwd(), opts.agent ?? activeAgent()));
        refreshNativeMemory(process.cwd(), agentId);
        console.log(opts.json ? json({ agentId, rebuilt: true }) : `Rebuilt native.md for ${agentId}.`);
        return;
      }
      if (opts.recordExisting !== undefined) {
        const { previewExistingReasoningMemory, recordExistingReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        try {
          const agentId = opts.agent ?? activeAgent();
          const signing = typeof opts.recordExisting === "string";
          const { promptPassphrase } = await import("./vault/vaultCli.js");
          const factor = signing ? await (await import("./vault/operatorContext.js")).confirmOperatorFactor(process.cwd(), "amc memory retrieve --record-existing",
            opts.sessionTokenFile === undefined ? { ask: promptPassphrase } : { sessionTokenFile: opts.sessionTokenFile }) : null;
          const out = typeof opts.recordExisting === "string" && factor !== null
            ? recordExistingReasoningMemory(process.cwd(), agentId, opts.recordExisting, factor) : previewExistingReasoningMemory(process.cwd(), agentId);
          if (opts.json) { console.log(json(out)); return; }
          // Signing vouches the person read each item, so every field a consumer loads is printed in full (escaped).
          for (const item of out.items) {
            console.log(`${id(item.memoryId)} digest ${digest(item.itemSha256)} written ${text(item.createdAt, 64)} signature verifies`);
            console.log(`  lesson type: ${field(item.lessonType)}; consumers: ${field(item.allowedConsumers)}; resource: ${field(item.affectedResource)}`);
            console.log(`  evidence: ${field(item.evidenceRefs)}`);
            console.log(`  summary:\n${quoted(item.summary)}\n  end of ${id(item.memoryId)} digest ${digest(item.itemSha256)}`);
          }
          for (const item of out.excluded) console.log(chalk.yellow(`not listed: ${id(item.memoryId)} digest ${digest(item.itemSha256)}: ${text(item.reason, 500)}`));
          console.log(signing ? chalk.green(`Signed the list of ${out.items.length} pre-gate memory item(s), digest ${out.listSha256}.`)
            : `List digest ${out.listSha256} (${out.items.length} item(s)). Signing it vouches that you read each item above and want it to load. `
              + `To sign: amc memory retrieve --record-existing ${out.listSha256}`);
        } catch (error) {
          failWith(error);
        }
        return;
      }
      if (opts.pending) {
        const { listHeldReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        const held = listHeldReasoningMemory(process.cwd(), opts.agent ?? activeAgent());
        if (opts.json) { console.log(json({ held })); return; }
        if (held.length === 0) console.log("No memory items are held from loading.");
        for (const row of held) {
          console.log(`${row.memoryId === null ? text(row.file, 512) : id(row.memoryId)}: ${text(row.status, 64)}: ${text(row.reason, 1000)}`);
          if (row.item) console.log(`  digest ${digest(row.item.itemSha256)}\n  ${text(row.item.summary, 200)}`);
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
        console.log(json(result));
        return;
      }
      for (const item of result.items) {
        console.log(`${id(item.memoryId)}: ${text(item.lessonType, 64)} confidence=${text(item.confidence, 32)} expires=${text(item.expiresAt, 64)}`);
        console.log(`  ${text(item.summary, 1000)}`);
      }
      // After an upgrade every older item is held until a person signs the list once; say so instead of printing nothing.
      const { listHeldReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
      const held = listHeldReasoningMemory(process.cwd(), result.agentId).length;
      if (held > 0) console.log(chalk.yellow(`${held} memory item(s) are held from loading until a person reviews them. See them with `
        + "amc memory retrieve --pending. Items written before this version of AMC can be signed once, at your own terminal, with "
        + "amc memory retrieve --record-existing."));
    });
  memory
    .command("show <selector>")
    .description("Show one reasoning memory item, or accept or reject one held for review")
    .option("--agent <agentId>", "agent ID (overrides global --agent)")
    .option("--accept <digest>", "accept the pending item with this exact ID and the digest show printed: it loads from now on (signed record)")
    .option("--reject <digest>", "remove the text of a pending or active item using the digest show printed and record the signed decision")
    .option("--json", "print JSON")
    .option("--session-token-file <file>", "with --accept or --reject: owner sign-in from amc approvals login, instead of typing the vault passphrase")
    .action(async (selector: string, opts: { agent?: string; accept?: string; reject?: string; json?: boolean; sessionTokenFile?: string }) => {
      const reviewed = opts.accept ?? opts.reject;
      if (reviewed !== undefined) {
        const { reviewReasoningMemory } = await import("./learning/reasoningMemoryReview.js");
        try {
          if (opts.accept !== undefined && opts.reject !== undefined) throw new Error("Choose --accept or --reject, not both.");
          const { confirmOperatorFactor } = await import("./vault/operatorContext.js");
          const { promptPassphrase } = await import("./vault/vaultCli.js");
          const factor = await confirmOperatorFactor(process.cwd(), "amc memory show --accept|--reject",
            opts.sessionTokenFile === undefined ? { ask: promptPassphrase } : { sessionTokenFile: opts.sessionTokenFile });
          const out = reviewReasoningMemory({ workspace: process.cwd(), agentId: opts.agent ?? activeAgent(), memoryId: selector,
            reviewedSha256: reviewed, decision: opts.accept !== undefined ? "accept" : "reject", factor });
          if (opts.json) console.log(json(out));
          else console.log(chalk.green(`${id(out.item.memoryId)}: ${text(out.item.status, 64)} (signed record ${text(out.auditEventId, 128)})`));
        } catch (error) {
          failWith(error);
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
        console.log(json(item));
        return;
      }
      console.log(`${id(item.memoryId)}: ${text(item.lessonType, 64)} ${text(item.status, 64)}`);
      console.log(`Digest: ${digest(item.itemSha256)}`);
      if (item.allowedConsumers.includes("native")) console.log("Accepting this item permits recall by this agent and its model until expiry or rejection.");
      console.log(quoted(item.summary));
      console.log(`Evidence: ${Array.isArray(item.evidenceRefs) ? item.evidenceRefs.map((ref) => text(ref?.ref, 512)).join(", ") : INVALID}`);
    });
}
