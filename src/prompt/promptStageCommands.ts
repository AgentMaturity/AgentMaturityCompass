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
