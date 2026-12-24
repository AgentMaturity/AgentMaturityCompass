import { success, warning } from "../cliFormat.js";
import type { DoctorReport } from "./doctorRules.js";
import { doctorNeeds } from "./doctorWords.js";

export function renderDoctorText(report: DoctorReport): string {
  const lines: string[] = [];
  const passCount = report.checks.filter(c => c.status === "PASS").length;
  const failCount = report.checks.filter(c => c.status === "FAIL").length;
  const warnCount = report.checks.filter(c => c.status === "WARN").length;
  const infoCount = report.checks.filter(c => c.status === "INFO").length;
  lines.push(failCount ? warning("Some checks failed. See the fixes below.") :
    warnCount ? warning("Review the warnings before you start.") : success("AMC is ready for the checks listed here."));
  for (const need of doctorNeeds(report.checks)) lines.push(`- ${need.says}${need.run ? `\n    ${need.run}` : ""}`);
  const label = report.mode === "INSTALL" && report.ok
    ? "INSTALL READY"
    : report.ok
      ? "PASS"
      : "NEEDS ATTENTION";
  lines.push(`Doctor mode: ${report.mode}${report.strict ? " (strict)" : ""}`);
  lines.push(report.liveProbes
    ? "Probe scope: live notary/gateway probes explicitly requested; provider charges may apply. Skipped probes are not passed."
    : "Probe scope: local diagnostics; no live notary signing, gateway model requests or diagnostic lease issuance. Local adapter version probes may run.");
  lines.push(`Doctor result: ${label} (${passCount} pass, ${failCount} fail, ${warnCount} warn, ${infoCount} info)`);
  if (report.mode === "INSTALL" && report.ok) {
    lines.push("  CLI installation is ready. Type amc to get started.");
  }
  const warnWithFix = report.checks.filter(c => c.status === "WARN" && typeof c.fixHint === "string" && c.fixHint.length > 0);
  if (failCount > 0) {
    lines.push("  Check each failure before you let an agent work.");
  } else if (warnWithFix.length > 0) {
    lines.push(`  Warnings with a fix: ${warnWithFix.length}. AMC may refuse work until you fix these.`);
  } else if (infoCount > 0) {
    lines.push(`  Read the notes below for details.`);
  }
  const order = ["FAIL", "WARN", "INFO", "PASS"];
  for (const row of [...report.checks].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))) {
    lines.push(`[${row.status}] ${row.id}: ${row.message}`);
    if (row.fixHint) {
      lines.push(`  fix: ${row.fixHint}`);
    }
  }
  lines.push("These checks do not show that a sign-in, job or release will succeed.");
  return lines.join("\n");
}
