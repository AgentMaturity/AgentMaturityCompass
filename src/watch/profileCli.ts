import chalk from "chalk";
import { ProfileError } from "./profileInput.js";
import { readProfile, setSensitivity } from "./workspaceProfile.js";

interface Options {
  agent: string;
  json?: boolean;
  limit?: string;
  sensitivity?: string;
}

export async function profileCli(workspace: string, command: "start" | "status" | "anomalies", options: Options) {
  const { agent, json } = options;
  try {
    if (options.limit !== undefined && !/^(?:[1-9][0-9]?|100)$/.test(options.limit)) {
      throw new ProfileError(400, "Choose an alert limit from 1 to 100.");
    }
    const report = command === "start"
      ? await setSensitivity(workspace, agent, options.sensitivity ?? "medium")
      : readProfile(workspace, agent);
    const { profile, anomalies } = report;
    const visible = command === "anomalies" ? anomalies.slice(0, Number(options.limit ?? 20)) : anomalies;
    if (json) {
      console.log(JSON.stringify({ ...report, anomalies: visible }));
    } else {
      console.log(chalk.bold("Reported activity for " + report.agentId));
      if (command === "start") console.log("Saved the sensitivity. Submit samples through Studio’s profiler API. This command does not start a background collector.");
      console.log("These samples come from the caller. AMC signs their receipt and leaves the maturity score unchanged.");
      console.log("Sensitivity " + report.sensitivity + " · " + report.sampleCount + " samples in the last hour · " + report.latencySamples + " with latency");
      console.log(profile ? report.message : chalk.yellow(report.message));
      if (report.truncated) console.log(chalk.yellow("Only the newest " + report.sampleLimit + " samples are included."));
      if (profile && report.latencySamples) console.log("95th percentile latency " + profile.p95LatencyMs + " ms");
      if (report.latencySamples < report.minimumSamples) console.log("A latency comparison requires 50 timed samples.");
      console.log("Alerts in this window " + anomalies.length);
      if (command === "anomalies") {
        for (const alert of visible) {
          const color = alert.severity === "critical" ? chalk.red : alert.severity === "warn" ? chalk.yellow : chalk.gray;
          console.log(color("[" + alert.severity + "] " + alert.description));
        }
      }
      if (report.historyHash) console.log("Signed history " + report.historyHash);
    }
    if (command !== "start" && (!profile || report.truncated)) process.exitCode = 2;
  } catch (error) {
    const message = error instanceof ProfileError ? error.message : "Could not read the history. Check your workspace and signing access.";
    if (json) console.log(JSON.stringify({ state: "error", message }));
    else console.error(chalk.red(message));
    process.exitCode = 1;
  }
}
