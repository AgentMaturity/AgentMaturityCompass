import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import {
  createResearchSchedule,
  researchScheduleStatus,
  tickResearchSchedule,
  cancelResearchSchedule,
  decideResearchProposal,
} from "./projectResearchSchedule.js";

export function registerResearchSchedules(trace: Command) {
  const schedule = trace
    .command("research-schedule")
    .description("Run bounded local evidence research and record proposal dispositions");
  const scoped = (cmd: Command) => cmd.requiredOption("--session-token-file <path>");
  const ctx = (opts: { sessionTokenFile: string }) => ({
    workspace: process.cwd(),
    session: opts.sessionTokenFile,
  });
  const show = (result: unknown) => console.log(JSON.stringify(result, null, 2));
  scoped(schedule.command("create <definition>")).action(async (file, opts) =>
    show(await createResearchSchedule(ctx(opts), JSON.parse(readFileBounded(file, 16384).toString("utf8"))))
  );
  scoped(schedule.command("status <id>")).action((id, opts) => show(researchScheduleStatus(ctx(opts), id)));
  scoped(schedule.command("cancel <id>")).action(async (id, opts) =>
    show(await cancelResearchSchedule(ctx(opts), id))
  );
  scoped(schedule.command("tick <id>"))
    .requiredOption("--window-end <ms>")
    .action(async (id, opts) => show(await tickResearchSchedule(ctx(opts), id, Number(opts.windowEnd))));
  scoped(schedule.command("run-due <id>"))
    .option("--max-windows <count>", "maximum completed windows per invocation", "1")
    .action(async (id, opts) => {
      const context = ctx(opts),
        max = Number(opts.maxWindows);
      if (!Number.isSafeInteger(max) || max < 1 || max > 32) throw Error("Select 1 to 32 windows.");
      const cancel = new AbortController(),
        stop = () => cancel.abort();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        const windows = [];
        for (let n = 0; n < max && !cancel.signal.aborted; n++) {
          const end = researchScheduleStatus(context, id).nextWindowEndMs;
          if (end === null || end > Date.now()) break;
          const receipt = await tickResearchSchedule(context, id, end, cancel.signal);
          windows.push({ toMs: end, state: receipt.state, proposal: receipt.proposalId });
        }
        show({ id, windows, externalCostUsd: 0 });
      } finally {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
      }
    });
  for (const verb of ["accept", "dismiss"] as const)
    scoped(schedule.command(verb + " <id> <proposal>"))
      .requiredOption("--reason <text>")
      .action(async (id, proposal, opts) =>
        show(
          await decideResearchProposal(
            ctx(opts),
            id,
            proposal,
            verb === "accept" ? "accepted" : "dismissed",
            opts.reason
          )
        )
      );
}
