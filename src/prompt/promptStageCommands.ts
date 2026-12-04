import { closeSync, constants, openSync } from "node:fs";
import { boundedRead } from "../utils/boundedRead.js";
import type { Command } from "commander";
import {
  requestPromptStageReview,
  filePromptStageReview,
  applyPromptStage,
  pinPromptStage,
  preparePromptStage,
  promptStageHistory,
} from "./promptStages.js";
export function registerPromptStageCommands(pack: Command) {
  const stage = pack.command("stage").description("Manage prompt pack approvals and pin a pack digest to a release stage");
  stage.command("preview").description("Stream one reviewed stage through an explicitly selected loopback Ollama model")
    .requiredOption("--agent <id>").requiredOption("--stage <name>").requiredOption("--expect <stage-event>")
    .requiredOption("--session <operator-token-file>").requiredOption("--model <local-model>").requiredOption("--prompt-file <file>")
    .requiredOption("--max-tokens <count>").option("--port <number>", "Loopback provider port", "11434")
    .option("--timeout-ms <ms>", "Stop the run at this deadline", "30000").action(async opts => {
      const { previewPromptStage } = await import("./promptStagePreview.js");
      const { readFileBounded } = await import("../utils/boundedRead.js");
      const prompt = new TextDecoder("utf-8", {fatal:true}).decode(readFileBounded(opts.promptFile, 16384));
      const abort = new AbortController();
      const stop = () => abort.abort();
      process.once("SIGINT", stop);
      try {
        const report = await previewPromptStage(process.cwd(), opts.session, opts.agent, opts.stage, {event: opts.expect,
          prompt, model: opts.model, maxTokens: Number(opts.maxTokens), port: Number(opts.port), timeoutMs: Number(opts.timeoutMs)},
        abort.signal, frame => { console.log(JSON.stringify(frame)); });
        console.log(JSON.stringify(report));
        if (report.state !== "completed") process.exitCode = report.state === "stopped" ? 130 : 1;
      } finally { process.removeListener("SIGINT", stop); }
    });
  for (const verb of ["prepare", "apply", "history", "pin"] as const) {
    const cmd = stage
      .command(verb)
      .requiredOption("--agent <id>")
      .requiredOption("--stage <name>")
      .requiredOption("--session <token-file>");
    if (verb === "prepare" || verb === "apply")
      cmd.requiredOption("--expect <event-or-empty>").option("--snapshot <file>").option("--rollback-to <event>");
    cmd.action(
      async (opts: {
        agent: string;
        stage: string;
        session: string;
        expect?: string;
        snapshot?: string;
        rollbackTo?: string;
      }) => {
        const ws = process.cwd(),
          input = {
            agent: opts.agent,
            stage: opts.stage,
            expected: opts.expect === "empty" ? null : opts.expect!,
            candidate: opts.snapshot,
            rollbackTo: opts.rollbackTo,
          };
        const result =
          verb === "prepare"
            ? preparePromptStage(ws, opts.session, input)
            : verb === "apply"
            ? await applyPromptStage(ws, opts.session, input)
            : verb === "history"
            ? promptStageHistory(ws, opts.session, opts.agent, opts.stage)
            : pinPromptStage(ws, opts.session, opts.agent, opts.stage);
        console.log(JSON.stringify(result, null, 2));
      }
    );
  }
  stage
    .command("request-review")
    .requiredOption("--agent <id>")
    .requiredOption("--stage <name>")
    .requiredOption("--session <reviewer-token-file>")
    .requiredOption("--requester <user-id>")
    .requiredOption("--expect <event-or-empty>")
    .requiredOption("--decision <approved-or-rejected>")
    .requiredOption("--reason <text>")
    .option("--snapshot <file>")
    .option("--rollback-to <event>")
    .action(async (opts) => {
      const input = {
        agent: opts.agent,
        stage: opts.stage,
        expected: opts.expect === "empty" ? null : opts.expect,
        candidate: opts.snapshot,
        rollbackTo: opts.rollbackTo,
      };
      console.log(
        JSON.stringify(
          await requestPromptStageReview(
            process.cwd(),
            opts.session,
            input,
            opts.requester,
            opts.decision,
            opts.reason
          ),
          null,
          2
        )
      );
    });
  stage
    .command("file-review")
    .requiredOption("--session <reviewer-token-file>")
    .requiredOption("--record <file>")
    .action(async (opts) => {
      const fd = openSync(opts.record, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(boundedRead(fd, 128 * 1024)));
      } finally {
        closeSync(fd);
      }
      console.log(JSON.stringify(await filePromptStageReview(process.cwd(), opts.session, value), null, 2));
    });
}
