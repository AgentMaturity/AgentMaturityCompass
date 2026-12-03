import type { Command } from "commander";
import {
  changeOnlineSchedule,
  onlineScheduleStatus,
  prepareOnlineSchedule,
  startOnlineSchedule,
  tickOnlineSchedule,
} from "./onlineProjectionSchedule.js";

export function registerOnlineScheduleCommands(online: Command, readSpec: (path: string) => unknown) {
  const schedule = online
    .command("schedule")
    .description("Run anchored local evaluation windows with an explicit foreground worker");
  for (const verb of ["create", "preview"] as const) {
    schedule
      .command(verb)
      .requiredOption("--spec <file>")
      .requiredOption("--session <token-file>")
      .action(async (opts: { spec: string; session: string }) => {
        console.log(
          JSON.stringify(
            await prepareOnlineSchedule(process.cwd(), opts.session, readSpec(opts.spec), verb === "preview"),
            null,
            2
          )
        );
      });
  }
  for (const verb of ["status", "tick", "start", "pause", "resume", "cancel"] as const) {
    const cmd = schedule.command(verb).argument("<id>").requiredOption("--session <token-file>");
    if (verb === "start")
      cmd
        .option("--max-ticks <count>", "maximum worker ticks (1 through 3600)", "120")
        .option("--poll-ms <ms>", "time between ticks (100 through 60000 ms)", "1000");
    cmd.action(async (id: string, opts: { session: string; maxTicks?: string; pollMs?: string }) => {
      const workspace = process.cwd();
      let result: unknown;
      if (verb === "status") result = onlineScheduleStatus(workspace, opts.session, id);
      else if (verb === "tick") result = await tickOnlineSchedule(workspace, opts.session, id);
      else if (verb === "start") {
        const abort = new AbortController(),
          stop = () => abort.abort();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        try {
          result = await startOnlineSchedule(workspace, opts.session, id, {
            maxTicks: Number(opts.maxTicks),
            pollMs: Number(opts.pollMs),
            signal: abort.signal,
          });
        } finally {
          process.removeListener("SIGINT", stop);
          process.removeListener("SIGTERM", stop);
        }
      } else result = await changeOnlineSchedule(workspace, opts.session, id, verb);
      console.log(JSON.stringify(result, null, 2));
    });
  }
}
