import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import { proposeGroupUse, fileGroupUse, evaluateGroupOutcomes, requestGroupUse } from "./groupOutcomeAudit.js";
export function registerGroupOutcomeCli(model: Command) {
  const audit = model.command("groups").description("Review an aggregate-only cohort comparison");
  const read = (file: string) => JSON.parse(readFileBounded(file, 1024 * 1024).toString("utf8"));
  const scoped = (c: Command) => c.requiredOption("--project <id>").requiredOption("--session-token-file <path>");
  scoped(audit.command("propose <file>")).action(async (file, o) =>
    console.log(JSON.stringify(await proposeGroupUse(process.cwd(), o.sessionTokenFile, o.project, read(file))))
  );
  scoped(audit.command("request <file>"))
    .requiredOption("--expires <iso-time>")
    .requiredOption("--agent <id>")
    .action(async (file, o) => {
      console.log(
        JSON.stringify(
          await requestGroupUse(process.cwd(), o.sessionTokenFile, o.agent, o.project, read(file), o.expires),
          null,
          2
        )
      );
    });
  audit
    .command("file-review <request>")
    .requiredOption("--session-token-file <path>")
    .action(async (file, o) => {
      const review = await fileGroupUse(process.cwd(), o.sessionTokenFile, read(file));
      console.log(JSON.stringify({ reviewId: review.reviewId }));
    });
  scoped(audit.command("report <file>")).action((file, o) =>
    console.log(
      JSON.stringify(evaluateGroupOutcomes(process.cwd(), o.sessionTokenFile, o.project, read(file)), null, 2)
    )
  );
}
