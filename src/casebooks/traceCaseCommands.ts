import { typedRubric } from "./traceCaseRubrics.js";
import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import {
  createTraceCase,
  changeTraceCase,
  enrollTraceCaseHistory,
  publishTraceCase,
  showTraceCase,
  traceCaseInbox,
  type TraceCaseLabel,
} from "./traceCaseReview.js";

function localText(path: string): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    readFileBounded(path, 8192)
  );
}
const output = (value: unknown) => {
  console.log(JSON.stringify(value, null, 2));
};
function tracked(command: Command) {
  return command.requiredOption(
    "--session-token-file <path>",
    "Private tracked human session"
  );
}
function current(command: Command) {
  return tracked(command)
    .requiredOption(
      "--sequence <number>",
      "Revision read from the queue",
      Number
    )
    .requiredOption("--rubric <sha256>", "Digest of the rubric reviewed");
}
function verdict(command: Command) {
  return command
    .requiredOption(
      "--decision <kind>",
      "reference, numeric, category, reject or abstain"
    )
    .option(
      "--reference-file <path>",
      "Independent UTF-8 answer, compared exactly; keep private source text out"
    );
}
function labelOf(options: {
  decision: string;
  referenceFile?: string;
}): TraceCaseLabel {
  if (options.decision === "reference" && options.referenceFile)
    return { kind: "reference", value: localText(options.referenceFile) };
  if (options.decision === "numeric" && options.referenceFile) {
    const value: unknown = JSON.parse(localText(options.referenceFile));
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error("The numeric answer must be a finite JSON number.");
    return { kind: "numeric", value };
  }
  if (options.decision === "category" && options.referenceFile)
    return { kind: "category", value: localText(options.referenceFile).trim() };
  if (
    (options.decision === "reject" || options.decision === "abstain") &&
    !options.referenceFile
  )
    return { kind: options.decision };
  throw new Error(
    "Provide an answer file for a reference, or choose reject or abstain without a file."
  );
}
export function registerTraceCaseCommands(trace: Command): void {
  const cases = trace
    .command("case")
    .description(
      "Review a projected span and publish an exact-answer regression example"
    );
  tracked(cases.command("draft"))
    .requiredOption("--agent <id>")
    .requiredOption("--project <id>")
    .requiredOption("--lease <id>")
    .requiredOption("--event <id>")
    .requiredOption("--dataset <name>")
    .requiredOption("--head <sha256>", "Expected dataset revision")
    .requiredOption(
      "--prompt-file <path>",
      "Human-authored, redacted test input"
    )
    .option(
      "--rubric-file <path>",
      "Versioned numeric or categorical span rubric"
    )
    .requiredOption("--reviewers <ids>", "Two comma-separated active user IDs")
    .action(async (opts) => {
      const reviewers = String(opts.reviewers)
        .split(",")
        .map((id) => id.trim());
      if (reviewers.length !== 2 || reviewers.some((id) => !id))
        throw new Error("Assign exactly two human reviewers.");
      output(
        await createTraceCase(process.cwd(), opts.sessionTokenFile, {
          source: {
            agentId: opts.agent,
            projectId: opts.project,
            leaseId: opts.lease,
            eventId: opts.event,
          },
          dataset: opts.dataset,
          expectedHead: opts.head,
          prompt: localText(opts.promptFile),
          reviewers: [reviewers[0]!, reviewers[1]!],
          ...(opts.rubricFile
            ? {
                rubricDefinition: typedRubric.parse(
                  JSON.parse(localText(opts.rubricFile))
                ),
              }
            : {}),
        })
      );
    });
  tracked(cases.command("enroll-history <id>"))
    .description("Enroll an existing signed case using its independently retained latest review")
    .requiredOption("--sequence <number>", "Exact zero-based revision", Number)
    .requiredOption("--review-digest <sha256>", "Independently trusted latest review digest")
    .action(async (id, opts) =>
      output(await enrollTraceCaseHistory(process.cwd(), opts.sessionTokenFile, id, opts.sequence, opts.reviewDigest))
    );
  tracked(cases.command("inbox"))
    .option("--after <id>")
    .option("--limit <number>", "Assignments checked per page", Number)
    .action((opts) =>
      output(
        traceCaseInbox(
          process.cwd(),
          opts.sessionTokenFile,
          opts.after,
          opts.limit
        )
      )
    );
  tracked(cases.command("show <id>")).action((id, opts) =>
    output(showTraceCase(process.cwd(), opts.sessionTokenFile, id))
  );
  verdict(current(cases.command("label <id>"))).action(async (id, opts) =>
    output(
      await changeTraceCase(
        process.cwd(),
        opts.sessionTokenFile,
        id,
        opts.sequence,
        opts.rubric,
        {
          action: "label",
          label: labelOf(opts as { decision: string; referenceFile?: string }),
        }
      )
    )
  );
  current(cases.command("recuse <id>"))
    .requiredOption("--reason <text>")
    .action(async (id, opts) =>
      output(
        await changeTraceCase(
          process.cwd(),
          opts.sessionTokenFile,
          id,
          opts.sequence,
          opts.rubric,
          {
            action: "recuse",
            reason: opts.reason,
          }
        )
      )
    );
  current(cases.command("reassign <id>"))
    .requiredOption("--from <userId>")
    .requiredOption("--to <userId>")
    .requiredOption("--reason <text>")
    .action(async (id, opts) =>
      output(
        await changeTraceCase(
          process.cwd(),
          opts.sessionTokenFile,
          id,
          opts.sequence,
          opts.rubric,
          {
            action: "reassign",
            from: opts.from,
            to: opts.to,
            reason: opts.reason,
          }
        )
      )
    );
  verdict(current(cases.command("adjudicate <id>")))
    .requiredOption("--reason <text>")
    .action(async (id, opts) =>
      output(
        await changeTraceCase(
          process.cwd(),
          opts.sessionTokenFile,
          id,
          opts.sequence,
          opts.rubric,
          {
            action: "adjudicate",
            label: labelOf(
              opts as { decision: string; referenceFile?: string }
            ),
            reason: opts.reason,
          }
        )
      )
    );
  tracked(cases.command("publish <id>")).action(async (id, opts) =>
    output(await publishTraceCase(process.cwd(), opts.sessionTokenFile, id))
  );
}
