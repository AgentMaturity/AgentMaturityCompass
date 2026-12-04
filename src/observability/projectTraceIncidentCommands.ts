import type { Command } from "commander";
import { constants, closeSync, openSync } from "node:fs";
import { boundedRead } from "../utils/boundedRead.js";
import { parseCanonicalJson } from "../utils/json.js";
import {
  configureIncidentSink,
  configureIncidentProvider,
  dispatchIncidentProvider,
  deliverProjectIncident,
  flagProjectIncident,
  linkIncidentCase,
  projectIncidentRecurrence,
  projectIncidentStatus,
} from "./projectTraceIncidents.js";

type Opts = {
  agent: string;
  project: string;
  sessionTokenFile: string;
  breachEnd?: string;
  reason?: string;
  until?: string;
  transition?: "breach" | "recovery";
  sink?: string;
  disable?: boolean;
  channel?: string;
  provider?: boolean;
  retry?: boolean;
  issue?: string;
  dataset?: string;
  revision?: string;
  example?: string;
  decision?: string;
  linkSequence?: string;
  through?: string;
};
export function registerProjectTraceIncidentCommands(trace: Command) {
  const incident = trace
    .command("incident")
    .description("Acknowledge, silence, deliver and link a signed project monitor incident");
  for (const verb of ["status", "ack", "silence", "configure-sink", "configure-provider", "deliver", "link-case", "recurrence"] as const) {
    const cmd = incident
      .command(verb + " <monitor>")
      .requiredOption("--agent <id>")
      .requiredOption("--project <id>")
      .requiredOption("--session-token-file <path>");
    if (verb !== "configure-sink" && verb !== "configure-provider") cmd.requiredOption("--breach-end <ms>", "end of the signed breach window");
    if (verb === "ack" || verb === "silence") cmd.requiredOption("--reason <text>");
    if (verb === "silence") cmd.requiredOption("--until <ms>", "finite expiry within 30 days");
    if (verb === "configure-sink") cmd.option("--sink <name>", "workspace-local outbox name").option("--disable");
    if (verb === "configure-provider") cmd.option("--channel <id>", "signed HTTPS JSON connector").option("--disable");
    if (verb === "deliver") cmd.requiredOption("--transition <breach-or-recovery>").option("--provider", "dispatch the signed local notice").option("--retry", "retry an external dispatch using the same receiver key");
    if (verb === "recurrence") cmd.requiredOption("--link-sequence <number>", "signed decision link sequence").requiredOption("--through <ms>", "end of the receipt-time observation");
    if (verb === "link-case")
      cmd
        .requiredOption("--issue <fingerprint>")
        .requiredOption("--dataset <name>")
        .requiredOption("--revision <sha256>")
        .requiredOption("--example <id>")
        .option("--decision <packet>", "verify an exact signed held-out decision");
    cmd.action(async (monitorId: string, opt: Opts) => {
      const ctx = {
          workspace: process.cwd(),
          session: opt.sessionTokenFile,
          scope: { agentId: opt.agent, projectId: opt.project },
          monitorId,
        },
        endMs = Number(opt.breachEnd);
      let value: unknown;
      if (verb === "configure-provider") {
        if (Boolean(opt.disable) === Boolean(opt.channel)) throw Error("Select a connector or disable external delivery.");
        value = await configureIncidentProvider(ctx, opt.disable ? null : opt.channel!);
      } else if (verb === "configure-sink") {
        if (Boolean(opt.disable) === Boolean(opt.sink))
          throw Error("Select a local sink name or disable delivery.");
        value = await configureIncidentSink(ctx, opt.disable ? null : opt.sink!);
      } else if (verb === "ack" || verb === "silence")
        value = await flagProjectIncident(
          ctx,
          endMs,
          verb,
          opt.reason!,
          opt.until === undefined ? undefined : Number(opt.until)
        );
      else if (verb === "deliver") {
        if (opt.retry && !opt.provider) throw Error("Only a provider dispatch accepts an explicit retry.");
        value = opt.provider ? await dispatchIncidentProvider(ctx, endMs, opt.transition!, opt.retry) : await deliverProjectIncident(ctx, endMs, opt.transition!);
      }
      else if (verb === "recurrence") value = projectIncidentRecurrence(ctx, endMs, Number(opt.linkSequence), Number(opt.through));
      else if (verb === "link-case") {
        let decisionPacket: unknown;
        if (opt.decision) {
          const fd = openSync(opt.decision, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
          try {
            decisionPacket = parseCanonicalJson(boundedRead(fd, 32 * 1024 * 1024));
          } finally {
            closeSync(fd);
          }
        }
        value = await linkIncidentCase(ctx, endMs, {
          fingerprint: opt.issue!,
          dataset: opt.dataset!,
          revision: opt.revision!,
          exampleId: opt.example!,
          decisionPacket,
        });
      } else value = projectIncidentStatus(ctx, endMs);
      console.log(JSON.stringify(value, null, 2));
    });
  }
}
