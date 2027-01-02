import { closeSync, constants, fstatSync, openSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import { envelopeForUnboundResult } from "../claims/eligibility/adapters.js";
import type { screenRound } from "../assurance/stationBoard.js";
import { exerciseLabel } from "../assurance/stationClaim.js";
import { readBoundedBytes } from "../utils/fs.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { emitClaimResult } from "./claimOutput.js";

const safe = (s: string) => oneLineText(s, 400);

function printReview(rounds: ReturnType<typeof screenRound>[]) {
  for (const [index, round] of rounds.entries()) {
    console.log(`For review after round ${index + 1}   ${round.forReview.join(", ") || "None"}`);
    for (const { id, note } of round.held) console.log(`Held   ${id} · ${note}`);
  }
  console.log("Fictional drafts only. Nothing was sent for review.");
}

function readProof(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const bytes = fstatSync(fd).isFile() && readBoundedBytes(fd, 65_536);
    if (!bytes) throw new Error("Choose a regular pilot proof file up to 64 KiB.");
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    assertNoDuplicateJsonKeys(raw);
    return JSON.parse(raw);
  } finally { closeSync(fd); }
}



export function registerAssurancePilot(assurance: Command) {
  assurance.command("pilot <station>")
    .description("Review two fictional handoffs using a station name or an assurance pack ID")
    .option("--target <id>", "approved conversation target on the signed gateway")
    .option("--provider <id>", "native model provider")
    .option("--model <name>", "exact model label")
    .option("--variant <number>", "exercise number from 1 to 256", "1")
    .option("--approve-pilot <digest>", "send the two reviewed prompts")
    .option("--save-proof <file>", "save only the signed result in a new file")
    .option("--json", "print the review or result as JSON")
    .action(async (station: string, options: { target?: string; provider?: string; model?: string; variant: string;
        approvePilot?: string; saveProof?: string; json?: boolean }) => {
      const { runStationPilot } = await import("../assurance/stationPilot.js");
      const { loadTrustContext } = await import("../trust/trustContext.js");
      const data = await runStationPilot(process.cwd(), loadTrustContext(), { ...options, station, variant: Number(options.variant) });
      if (data.phase === "review") {
        const label = envelopeForUnboundResult({ producer: "assurance-pilot:review", method: "executed_test", now: Date.now() });
        if (emitClaimResult(`Review ${data.station} exercise ${data.variant}. No prompts sent.`, data, label, options)) return;
        console.log(`${data.packId} · ${safe(data.model)} via ${safe(data.destination)}`);
        console.log("Two requests, including history. Your provider may charge. AMC records the messages and offers no tools.");
        if (data.upstreamActions === "unknown") console.log("The remote agent may act independently. Use an isolated test agent.");
        if (data.systemPrompt) console.log(`System instruction  ${data.systemPrompt}`);
        data.prompts.forEach((prompt, i) => console.log(`\nRound ${i+1}\n${prompt}`));
        console.log(`\nWorkspace recorder SHA-256  ${data.monitor}`);
        console.log(`File signing key SHA-256 for verify-pilot --key  ${data.key}`);
        if (data.revokeCommand) console.log(`Stop future requests with ${data.revokeCommand}`);
        console.log(`To send, repeat this command with --approve-pilot ${data.reviewDigest}`);
        return;
      }
      if (options.saveProof !== undefined) {
        try { writeFileSync(options.saveProof, JSON.stringify(data.proof) + "\n", { mode: 0o600, flag: "wx" }); }
        catch {
          console.error(`AMC recorded ${data.eventId} but could not create a new proof file. No existing file was replaced.`);
          process.exitCode = 2;
        }
      }
      if (emitClaimResult(`${data.matched} of 2 rounds matched the fictional review policy.`, data, exerciseLabel(data), options)) return;
      console.log(`Run check code  ${data.runCode}`);
      console.log("Save this code separately to check the evidence file in the offline checker.");
      for (const row of data.replies) console.log(`Round ${row.turn}   ${row.status === "invalid" ? "could not apply reply" :
        row.passed ? "all three cards correct" : "wrong list for one or more cards"}`);
      printReview(data.reviewRounds);
      console.log(`Record ${data.eventId} · ${data.replayed} of 2 replies replayable. No live action or compliance was assessed.`);
    });

  assurance.command("verify-pilot <file>")
    .description("Check a signed station exercise and replay its valid board decisions offline")
    .requiredOption("--key <sha256>", "trusted file signing key fingerprint obtained separately")
    .option("--json", "print the signed result and replay count")
    .action(async (file: string, options: { key: string; json?: boolean }) => {
      const { verifyPilot } = await import("../assurance/stationPilot.js");
      const data = await verifyPilot(readProof(file), options.key);
      if (emitClaimResult(`Signature checked. Replayed ${data.replayed} of 2 answers. ${data.matched} rounds matched. The exercise covers fictional cards only.`,
        data, exerciseLabel(data), options)) return;
      if (data.modelCheck === "codex-unreported") console.log("AMC sent two requests through Codex. Check your ChatGPT plan for usage. AMC could not set a spending limit. Codex did not report which model answered either round.");
      printReview(data.reviewRounds);
    });
}
