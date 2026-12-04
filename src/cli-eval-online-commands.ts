import { externalTraceContract, readExternalTraceResults } from "./eval/externalTraceResults.js";
import { readFileBounded } from "./utils/boundedRead.js";
import type { Command } from "commander";
import { constants, closeSync, openSync } from "node:fs";
import { boundedRead } from "./utils/boundedRead.js";
import { assertNoDuplicateJsonKeys } from "./utils/json.js";
import { advanceOnlineJob, onlineJobStatus, prepareOnlineJob } from "./eval/onlineProjectionEval.js";
import { evaluatorDefinition, gradeObservation } from "./eval/projectionEvaluator.js";
import { registerOnlineScheduleCommands } from "./eval/onlineProjectionScheduleCommands.js";

function input(path: string, maxBytes = 64 * 1024): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(boundedRead(fd, maxBytes));
    const parsed: unknown = JSON.parse(content);
    assertNoDuplicateJsonKeys(content);
    return parsed;
  } finally {
    closeSync(fd);
  }
}

export function registerEvalOnlineCommands(group: Command) {
  const online = group
    .command("online")
    .description("Evaluate bounded samples from verified local span projections");
  registerOnlineScheduleCommands(online, input);
  online.command("external-contract <file>").description("Inspect a versioned imported evaluator contract and its SHA-256")
    .action((file:string) => console.log(JSON.stringify(externalTraceContract(input(file)),null,2)));
  online.command("external-results").description("Verify signed imported evaluator results offline or against a frozen local sample")
    .requiredOption("--contract <file>").requiredOption("--expect-contract <sha256>")
    .requiredOption("--results <file>").requiredOption("--key <pem>")
    .option("--job <id>", "select a signed online sample").option("--session <token-file>")
    .action((opts:{contract:string;expectContract:string;results:string;key:string;job?:string;session?:string})=>{
      if(Boolean(opts.job)!==Boolean(opts.session)) throw new Error("Supply both --job and --session to verify the local sample.");
      console.log(JSON.stringify(readExternalTraceResults({contract:input(opts.contract),expectedContract:opts.expectContract,
        results:input(opts.results, 2*1024*1024),publicKey:readFileBounded(opts.key,8192).toString("utf8"),
        ...(opts.job && opts.session ? {queue:{workspace:process.cwd(),session:opts.session,id:opts.job}} : {})}),null,2));
    });
  online
    .command("grade")
    .requiredOption("--evaluator <file>")
    .requiredOption("--observation <file>")
    .description("Grade one local metadata observation using the same evaluator as queued jobs")
    .action((opts: { evaluator: string; observation: string }) => {
      const { definition, digest } = evaluatorDefinition(input(opts.evaluator));
      console.log(
        JSON.stringify(
          { evaluatorDigest: digest, ...gradeObservation(definition.evaluator, input(opts.observation)) },
          null,
          2
        )
      );
    });
  for (const verb of ["preview", "create"] as const) {
    online
      .command(verb)
      .requiredOption("--spec <file>")
      .requiredOption("--session <token-file>")
      .action(async (opts: { spec: string; session: string }) => {
        console.log(
          JSON.stringify(
            await prepareOnlineJob(process.cwd(), opts.session, input(opts.spec), verb === "preview"),
            null,
            2
          )
        );
      });
  }
  online
    .command("status")
    .argument("<id>")
    .requiredOption("--session <token-file>")
    .action((id: string, opts: { session: string }) =>
      console.log(JSON.stringify(onlineJobStatus(process.cwd(), opts.session, id), null, 2))
    );
  for (const verb of ["run", "pause", "resume", "cancel"] as const) {
    const cmd = online.command(verb).argument("<id>").requiredOption("--session <token-file>");
    if (verb === "run") cmd.option("--batch <count>", "number of at most 100 spans to process", "25");
    cmd.action(async (id: string, opts: { session: string; batch?: string }) => {
      console.log(
        JSON.stringify(
          await advanceOnlineJob(process.cwd(), opts.session, id, verb, Number(opts.batch ?? 25)),
          null,
          2
        )
      );
    });
  }
}
