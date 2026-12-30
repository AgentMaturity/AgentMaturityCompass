import { html } from "../look/html.js";
import { time } from "../self/facts.js";

export const canMeasure = me => me.roles?.some(role => ["OWNER", "OPERATOR"].includes(role));

export function backup(report) {
  if (report?.lastBackupTs === null) return "There is no copy yet.";
  const stamp = time(report?.lastBackupTs), days = report?.warningThresholdDays;
  return stamp ? `Last copy on ${stamp}.${report.warning ? ` That is more than ${days} day${days === 1 ? "" : "s"} ago.` : ""}` : "AMC cannot read the last copy now.";
}

export function checks(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !["PASS", "INFO", "FAIL", "WARN"].includes(row?.status))) return "The check did not finish.";
  const n = rows.filter(check => ["FAIL", "WARN"].includes(check.status)).length;
  if (!n) return `${rows.length} check${rows.length === 1 ? "" : "s"} finished. None need a look.`;
  if (rows.length === 1) return "One check needs a look.";
  return `${n} of ${rows.length} checks need${n === 1 ? "s" : ""} a look.`;
}

export function locations(config, origin, studio) {
  const unlocked = config?.vault?.unlocked;
  const rows = [["Workspace", config?.workspace ? html`<bdi data-named>${config.workspace}</bdi>` : "Not known", ""], ["Files and records", ".amc", "In the workspace"],
    ["Keys for signing", ".amc/vault.amcvault", typeof unlocked === "boolean" ? unlocked ? "open" : "locked" : "Not known"],
    ["This app", origin, ""]];
  if (studio?.host && studio.gatewayPort) rows.push(["Where agents ask an AI", `${studio.host}:${studio.gatewayPort}`, "Host and port"]);
  return rows;
}

export function space(stats) {
  const sizes = [stats?.dbSizeBytes, stats?.blobs?.bytes, stats?.archive?.bytes, stats?.logsBytes];
  if (!sizes.every(Number.isFinite)) return "AMC could not measure the space.";
  const total = sizes.reduce((sum, n) => sum + n, 0);
  return `Records, stored files, archives and logs use ${total.toLocaleString("en-GB")} byte${total === 1 ? "" : "s"}.`;
}
