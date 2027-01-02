"use strict";

const fs = require("node:fs");
const { escapeMarkdown } = require("./report-text.cjs");

function readResult(path) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
  const fd = fs.openSync(path, flags);
  try {
    const stat = fs.fstatSync(fd);
    const { size } = stat;
    if (!stat.isFile() || size > 32 * 1024 * 1024) {
      throw new Error("Unexpected AMC result file.");
    }
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (read === 0) break;
      offset += read;
    }
    if (offset !== size) throw new Error("The AMC result file changed while reading.");
    const raw = bytes.subarray(0, offset).toString("utf8");
    const result = JSON.parse(raw);
    const secret = process.env.AMC_VAULT_PASSPHRASE;
    if (secret && (raw.includes(secret) || JSON.stringify(result).includes(JSON.stringify(secret).slice(1, -1)))) {
      throw new Error("The result contains the vault passphrase.");
    }
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

function dimensionTable(result, level) {
  const rows = result.dimensions && typeof result.dimensions === "object"
    ? Object.entries(result.dimensions).map(([name, data]) => [name, data?.score, result.assessmentBasis === "self_reported" ? level : data?.level])
    : (Array.isArray(result.layerScores) ? result.layerScores : []).map((layer) => [
      layer?.layerName, layer?.avgLevel ?? layer?.avgFinalLevel ?? layer?.totalScore, level,
    ]);
  return ["| Dimension | Score | Level |", "|-----------|-------|-------|",
    ...rows.map((row) => `| ${row.map(escapeMarkdown).join(" | ")} |`)].join("\n");
}

function incomplete(result) {
  return result.incomplete === true || result.questionApplicability?.status === "over_limit";
}

function gradeDetails(result) {
  const marked = result.questionApplicability?.notApplicable;
  const excluded = result.excludedCount ?? (Array.isArray(marked) ? marked.length : null);
  const version = result.methodologyVersion ?? result.methodology?.version;
  const count = Number.isSafeInteger(excluded) && excluded >= 0 ? ` · ${excluded} excluded` : "";
  const method = typeof version === "string" && /^\d{4}\.\d{2}\.\d{2}-r\d+$/.test(version) ? ` · ${version}` : "";
  return count + method;
}

function incompleteSummary(result) {
  const reason = result.incompleteReason ?? result.questionApplicability?.incompleteReason ?? "Review the exclusions before scoring again.";
  return `## ❌ AMC grade incomplete — ${escapeMarkdown(reason)}${gradeDetails(result)}`;
}

function scoreComment(env) {
  const footer = "---\n*[Agent Maturity Compass](https://github.com/AgentMaturity/AgentMaturityCompass) · amc-action v1*\n<!-- amc-action -->";
  const noResult = `## ❌ AMC: no result\n\nThe AMC evaluation step did not produce a score. See the job log.\n\n${footer}`;
  if (!env.RESULT_PATH) return noResult;
  const result = readResult(env.RESULT_PATH);
  if (incomplete(result)) return `${incompleteSummary(result)}\n\n${footer}`;
  const target = /^[0-5]$/.test(env.TARGET) ? Number(env.TARGET) : null;
  const passed = env.PASSED === "true";
  const baseScore = escapeMarkdown(env.BASE_SCORE);
  if (env.EVIDENCE === "none") {
    const hint = result.firstRunHint
      ? escapeMarkdown(result.firstRunHint)
      : "Capture evidence with `amc wrap <runtime> -- <your-agent-command>`, or reuse survey answers with `answers-file`.";
    const status = env.EVIDENCE_REMOVED === "true"
      ? `Evidence removed: the base branch scored ${baseScore}`
      : passed ? "No target level is set" : target === null ? "Target level must be 0 to 5" : `No measured level to compare with the required L${target}`;
    return `## ${passed ? "⚪" : "❌"} AMC: no evidence yet\n\nNo measured maturity score was produced. ${hint}\n\n**Status:** ${status}\n\n${footer}`;
  }
  if (!/^L[0-5]$/.test(env.LEVEL)) return noResult;
  let status = target === null ? "Target level must be 0 to 5" : passed
    ? `Meets${target > 0 ? ` required L${target}` : ""} threshold` : `Failed the gate for L${target}`;
  if (env.DROPPED === "true") status += ` · ⚠️ Score dropped from ${baseScore}`;
  const badge = /^https:\/\/img\.shields\.io\/badge\/[\w%.?=/:+;,-]+$/.test(env.BADGE) ? `![AMC Badge](${env.BADGE})\n\n` : "";
  return `## ${passed ? "✅" : "❌"} AMC Score: ${escapeMarkdown(env.SCORE)} (${env.LEVEL})${result.assessmentBasis === "self_reported" ? " (self-reported)" : ""}${gradeDetails(result)}\n\n${badge}${dimensionTable(result, env.LEVEL)}\n\n**Status:** ${status}\n\n${footer}`;
}

function scoreSummary(mode, result, label) {
  if (mode === "details") return gradeDetails(result);
  if (incomplete(result)) return incompleteSummary(result);
  if (mode === "no-evidence") {
    return ["## 🧭 AMC: no evidence yet", "",
      `No measured maturity score was produced for agent ${escapeMarkdown(label)}.`,
      escapeMarkdown(result.error), escapeMarkdown(result.firstRunHint)].join("\n");
  }
  return `\n${dimensionTable(result, label)}`;
}

if (require.main === module) {
  const [, , mode, path, label] = process.argv;
  try {
    const result = readResult(path);
    if (mode !== "validate") process.stdout.write(scoreSummary(mode, result, label) + "\n");
  } catch {
    console.error("AMC could not safely publish the score report.");
    process.exitCode = 1;
  }
}

module.exports = { scoreComment };
