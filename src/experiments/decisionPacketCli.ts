import type { Command } from "commander";
import { randomUUID } from "node:crypto";
import { linkSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readFileBounded } from "../utils/boundedRead.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { createDecisionPacket, verifyDecisionPacket } from "./decisionPacket.js";

export function registerDecisionPacketCommands(experiment: Command) {
  const packet = experiment.command("packet").description("Export and independently verify a historical gate decision");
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
      if (bytes.length > 32 * 1024 * 1024) throw new Error("Decision packet exceeds 32 MiB.");
      try {
        writeFileSync(temp, bytes, { flag: "wx", mode: 0o600, flush: true });
        linkSync(temp, out);
      } finally {
        rmSync(temp, { force: true });
      }
      console.log(JSON.stringify({ out, sha256: record.sha256, status: record.payload.status }));
    });
  packet
    .command("verify <file>")
    .requiredOption("--key <pem>", "Independently trusted decision signing public key")
    .option("--report-key <pem>", "Independently trusted report key when the report predates key rotation")
    .action((file, opts) => {
      const input = parseCanonicalJson(readFileBounded(file, 32 * 1024 * 1024));
      const key = readFileBounded(opts.key, 8192).toString("utf8");
      const reportKey = opts.reportKey ? readFileBounded(opts.reportKey, 8192).toString("utf8") : key;
      console.log(JSON.stringify(verifyDecisionPacket(input, key, reportKey)));
    });
}
