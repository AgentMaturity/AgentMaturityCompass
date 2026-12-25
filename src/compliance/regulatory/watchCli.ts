import chalk from "chalk";
import { checkSources, readSourceHistory, WatchError } from "./workspaceWatch.js";

const summary = {
  "manual-only": "This source needs manual review. AMC did not contact it.",
  unobserved: "No source check has been saved. Run amc compliance regulatory-check to establish a starting point.",
  baseline: "First reading saved. A later check is needed to compare changes.",
  mixed: "Some sources have only a first reading. Others have a comparison.",
  partial: "Some sources have no reading or could not be read. Earlier readings are still listed.",
  unavailable: "No selected live source answered successfully on its last check.",
  compared: "All selected live sources have a comparison on file."
};

export async function sourceReviewCli(workspace: string, mode: "check" | "review", opts: { framework?: string; json?: boolean }) {
  const input = { framework: opts.framework };
  try {
    const report = mode === "check" ? await checkSources(workspace, input) : readSourceHistory(workspace, input);
    const message = summary[report.state as keyof typeof summary];
    if (opts.json) console.log(JSON.stringify({ ...report, message }, null, 2));
    else {
      const color = report.state === "compared" || report.state === "baseline" ? chalk.cyan : chalk.yellow;
      console.log(color.bold(message));
      if (report.attempted) console.log("Public sources contacted  " + report.attempted);
      if (report.manualCount) console.log("Sources for manual review  " + report.manualCount);
      for (const source of report.observations) {
        const last = source.lastSuccessfulAt ? " · last read " + new Date(source.lastSuccessfulAt).toISOString() : "";
        console.log(`  ${source.framework} · ${source.name} · ${source.status}${last}`);
        if (source.status === "manual-only") console.log("    " + source.url);
      }
      if (report.attempted) console.log("New matches  " + report.newCount);
      if (report.count) console.log("Saved for review  " + report.count);
      for (const item of report.changes) {
        console.log(`  ${item.framework} · ${item.title}`);
        console.log("    " + item.source);
      }
      if (report.truncated) console.log("The saved list shows up to 60 recent matches. Check each publisher for the full history.");
      if (report.dueCount) console.log("Sources due for a check  " + report.dueCount);
      if (report.historyHash) console.log("Signed workspace record  " + report.historyHash);
      console.log(chalk.yellow("Source matches are prompts for human review. AMC has not assessed compliance or identified legal duties."));
    }
    if (["manual-only", "unobserved", "partial", "unavailable"].includes(report.state) ||
        (mode === "review" && (report.state !== "compared" || report.dueCount))) process.exitCode = 2;
  } catch (error) {
    const message = error instanceof WatchError ? error.message : "The source history is unavailable. Check the workspace and signing access.";
    if (opts.json) console.log(JSON.stringify({ state: "error", reviewRequired: true, message }));
    else console.error(chalk.red(message));
    process.exitCode = 1;
  }
}
