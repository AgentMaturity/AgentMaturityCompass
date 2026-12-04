import type { Command } from "commander";
import { randomUUID } from "node:crypto";
import { linkSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readFileBounded } from "../utils/boundedRead.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import {
  createDecisionPacket,
  verifyDecisionPacket,
} from "./decisionPacket.js";

export function registerDecisionPacketCommands(experiment: Command) {
  const packet = experiment
    .command("packet")
    .description("Export and independently verify a historical gate decision");
  packet
    .command("compare <manifest>")
    .description("Compare every declared held-out attempt using verified historical gate packets")
    .requiredOption("--key <pem>", "Independently trusted decision signing public key")
    .option("--report-key <pem>", "Independently trusted report key")
    .option("--html", "Render a standalone, offline HTML review")
    .action(async (manifest, opts) => {
      const { compareDecisionPackets } = await import("./nativeDecisionComparison.js");
      const key = readFileBounded(opts.key, 8192).toString("utf8");
      const reportKey = opts.reportKey ? readFileBounded(opts.reportKey, 8192).toString("utf8") : key;
      const compared = compareDecisionPackets(manifest, key, reportKey);
      if (opts.html) {
        const { nativeComparisonHtml } = await import("./nativeComparisonHtml.js");
        console.log(nativeComparisonHtml(compared));
      } else {
        console.log(JSON.stringify(compared, null, 2));
      }
    });
  packet
    .command("export <experimentId>")
    .requiredOption("--policy <path>")
    .requiredOption("--out <file>", "New private local file")
    .option("--agent <id>")
    .action(async (experimentId, opts) => {
      const record = await createDecisionPacket({
        workspace: process.cwd(),
        agentId: opts.agent,
        experimentId,
        policyPath: opts.policy,
      });
      const out = resolve(opts.out),
        temp = join(dirname(out), ".decision-" + randomUUID() + ".tmp");
      const bytes = Buffer.from(canonicalize(record));
      if (bytes.length > 32 * 1024 * 1024)
        throw new Error("Decision packet exceeds 32 MiB.");
      try {
        writeFileSync(temp, bytes, { flag: "wx", mode: 0o600, flush: true });
        linkSync(temp, out);
      } finally {
        rmSync(temp, { force: true });
      }
      console.log(
        JSON.stringify({
          out,
          sha256: record.sha256,
          status: record.payload.status,
        })
      );
    });
  packet
    .command("verify <file>")
    .requiredOption(
      "--key <pem>",
      "Independently trusted decision signing public key"
    )
    .option(
      "--report-key <pem>",
      "Independently trusted report key when the report predates key rotation"
    )
    .option(
      "--ci",
      "Exit 0 for pass, 1 for fail, 2 for inconclusive and 3 for unreadable or unverified evidence"
    )
    .action((file, opts) => {
      const verify = () => {
        const input = parseCanonicalJson(
          readFileBounded(file, 32 * 1024 * 1024)
        );
        const key = readFileBounded(opts.key, 8192).toString("utf8");
        const reportKey = opts.reportKey
          ? readFileBounded(opts.reportKey, 8192).toString("utf8")
          : key;
        return verifyDecisionPacket(input, key, reportKey);
      };
      if (!opts.ci) {
        console.log(JSON.stringify(verify()));
        return;
      }
      try {
        const result = verify();
        console.log(JSON.stringify(result));
        process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.status];
      } catch {
        console.log(
          JSON.stringify({ verified: false, status: "verification-error" })
        );
        process.exitCode = 3;
      }
    });
}
