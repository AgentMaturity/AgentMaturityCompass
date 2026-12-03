import { registerProjectTraceIncidentCommands } from "./projectTraceIncidentCommands.js";
import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import { metricDefinition, monitorDefinition, listProjectMetricRevisions, loadProjectMetric, sampleProjectMetric,
  saveProjectMetric, saveProjectMonitor } from "./projectTraceMetrics.js";
import { checkProjectMonitor, projectMonitorHistory } from "./projectTraceMonitor.js";

const send = (value: unknown) => console.log(JSON.stringify(value, null, 2));
const file = (path: string): unknown => JSON.parse(readFileBounded(path, 16_384).toString("utf8"));
const scope = (opt: { agent: string; project: string }) => ({agentId: opt.agent, projectId: opt.project});
const scoped = (command: Command) => command.requiredOption("--agent <agent>").requiredOption("--project <project>");

export function registerProjectTraceMetricCommands(trace: Command) {
  registerProjectTraceIncidentCommands(trace);
  scoped(trace.command("research <job>")).description("Read cited triage, span-kind coverage or evaluator-health findings")
    .requiredOption("--from <ms>").requiredOption("--until <ms>").requiredOption("--max-receipts <count>")
    .requiredOption("--traffic <kind>").option("--expected-kinds <list>").option("--online-job <id>").option("--session-token-file <path>")
    .action(async (job, opts) => {
      const { runProjectTraceResearch } = await import("./projectTraceResearch.js");
      const cancel = new AbortController();
      const stop = () => cancel.abort();
      process.once("SIGINT", stop);
      try {
        send(await runProjectTraceResearch(process.cwd(), { ...scope(opts), job, fromMs:Number(opts.from), untilMs:Number(opts.until),
          maxReceipts:Number(opts.maxReceipts), traffic:opts.traffic, expectedKinds:opts.expectedKinds?.split(","),
          onlineJobId:opts.onlineJob }, {signal:cancel.signal, sessionTokenFile:opts.sessionTokenFile}));
      } finally { process.removeListener("SIGINT", stop); }
    });
  const metric = trace.command("metric").description("Define and query local scoped trace metrics");
  metric.command("save <definition-file>").description("Save a project metric definition and print its revision digest")
    .action(path => { send({ id: saveProjectMetric(process.cwd(), metricDefinition.parse(file(path))) }); });
  metric.command("preview <definition-file>").requiredOption("--end <ms>").description("Evaluate a definition without saving it")
    .action((path, opts) => send(sampleProjectMetric(process.cwd(), metricDefinition.parse(file(path)), Number(opts.end))));
  scoped(metric.command("list")).description("List metric revisions for an agent and project")
    .action(opts => send(listProjectMetricRevisions(process.cwd(), scope(opts), "metrics")));
  scoped(metric.command("sample <revision>")).requiredOption("--end <ms>").option("--table", "print the same aggregate as tab-separated rows")
    .description("Read a pinned metric in a half-open receipt-time window")
    .action((revision, opts) => {
      const sample = sampleProjectMetric(process.cwd(), loadProjectMetric(process.cwd(), scope(opts), revision), Number(opts.end));
      if (!opts.table) { send(sample); return; }
      console.log("group\tstate\tvalue\tunit\tspans\tmeasured\tunknown");
      for (const cell of [sample.overall, ...sample.groups]) console.log([cell.group, cell.status, cell.value ?? "unavailable", sample.unit, cell.spanCount, cell.measured, cell.unknown].join("\t"));
    });
  scoped(metric.command("issues <revision>")).requiredOption("--end <ms>").description("List recurring error kinds and their scoped evidence")
    .action((revision, opts) => {
      const sample = sampleProjectMetric(process.cwd(), loadProjectMetric(process.cwd(), scope(opts), revision), Number(opts.end));
      send({startMs: sample.startMs, endMs: sample.endMs, incomplete: sample.unavailable > 0 || sample.conflicts > 0,
        unavailable: sample.unavailable, conflicts: sample.conflicts, excluded: sample.excluded, issues: sample.issues});
    });

  const monitor = trace.command("monitor").description("Evaluate a pinned trace metric and retain signed local transitions");
  monitor.command("save <definition-file>").description("Save a monitor threshold definition and print its revision digest")
    .action(path => { send({ id: saveProjectMonitor(process.cwd(), monitorDefinition.parse(file(path))) }); });
  scoped(monitor.command("list")).action(opts => send(listProjectMetricRevisions(process.cwd(), scope(opts), "monitors")));
  scoped(monitor.command("check <revision>")).requiredOption("--end <ms>").description("Evaluate one completed window and reconcile its monitor state")
    .action(async (revision, opts) => send(await checkProjectMonitor(process.cwd(), scope(opts), revision, Number(opts.end))));
  scoped(monitor.command("history <revision>")).description("Verify and read the signed local monitor record")
    .action((revision, opts) => send(projectMonitorHistory(process.cwd(), scope(opts), revision)));
}
