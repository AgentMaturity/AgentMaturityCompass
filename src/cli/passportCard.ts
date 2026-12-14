import { artifactClaim, emitClaimResult, withClaimFields } from "./claimOutput.js";
import type { Command } from "commander";

export function registerPassportCard(passport: Command) {
  passport.command("card <file>")
    .description("Review an agent passport for signed A2A discovery. Only an approved command opens a local listener.")
    .requiredOption("--bundle <file>", "private evidence bundle from the diagnostic run used by this agent passport")
    .requiredOption("--name <name>", "short public name, without private details")
    .requiredOption("--endpoint <url>", "public HTTPS address of your existing A2A 1.0 HTTP+JSON text agent")
    .requiredOption("--replay-origin <origin>", "HTTPS domain where authorized reviewers can obtain the bundle by digest")
    .option("--port <port>", "loopback port, or 0 to choose a free port", "0")
    .option("--approve <digest>", "start the reviewed local listener for up to one hour")
    .option("--json", "print machine-readable details")
    .action(async (file: string, opts: {
      bundle: string; name: string; endpoint: string; replayOrigin: string; port: string; approve?: string; json?: boolean;
    }) => {
      if (!/^\d{1,5}$/.test(opts.port)) throw new Error("Choose a local port or 0.");
      const { openPassportCard } = await import("../passport/agentCard.js");
      const result = await openPassportCard(process.cwd(), { ...opts, port: Number(opts.port), file });
      const claim = artifactClaim("passport");
      // The approved listener keeps stdout open. Emit its entire machine-readable handshake on one line.
      if (opts.json) return console.log(JSON.stringify(withClaimFields(result, claim)));
      emitClaimResult(result.phase === "review" ? "Agent Card review" : "Local Agent Card discovery", result, claim, opts);
      if (result.phase === "review") {
        console.log("No listener is running. Review the fields that anyone with access to the card could see.");
        console.log(JSON.stringify({ ...result.card, evidence: result.evidence, keyId: result.keyId }, null, 2));
        console.log("Your workspace signs these facts. They do not certify safety, compliance or the service at this address.");
        console.log("Confirm the address belongs to your text agent. Keep the bundle behind access checks. AMC uploads nothing.");
        console.log("To serve on this computer for up to an hour, repeat the command with --approve " + result.reviewDigest);
      } else {
        console.log("Local discovery is available at " + result.url);
        console.log("Share this public key through a trusted channel. Key ID " + result.keyId);
        console.log(result.publicKeyPem.trim());
        console.log("Stop with Ctrl+C. Discovery expires by " + new Date(result.expires).toISOString() + ". Copies may remain.");
      }
    });
}
