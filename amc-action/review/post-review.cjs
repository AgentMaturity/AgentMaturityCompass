"use strict";
// Writes a review that `amc review` made into the pull request. The words come from an AI that read a stranger's change, so
// the shape is checked first, and every letter that Markdown or GitHub could take for more than text is written as a code.
const { createHash } = require("node:crypto");
const { readFileSync, statSync } = require("node:fs");
const { escapeMarkdown } = require("../report-text.cjs");

const MAX_BYTES = 4 * 1024 * 1024;
/** GitHub takes 65,536 letters. */
const MAX_BODY = 60_000;
const NO_REVIEW = "This review cannot be read, so AMC wrote no comment.";

const text = (value, most) => typeof value === "string" && value.length > 0 && value.length <= most;
const names = value => Array.isArray(value) && value.length <= 5000 && value.every(name => text(name, 4096));
const isRemark = one => one !== null && typeof one === "object" && Object.keys(one).sort().join() === "description,file,line,quote,severity,side"
  && text(one.file, 4096) && (one.line === null || (Number.isSafeInteger(one.line) && one.line > 0)) && ["new", "old"].includes(one.side)
  && ["low", "medium", "high"].includes(one.severity) && typeof one.quote === "string" && one.quote.length <= 2000 && text(one.description, 2000);

/** The review, or an error when one letter is not as the first job left it. */
function readReview(file, sha256, commit) {
  if (statSync(file).size > MAX_BYTES) throw new Error(NO_REVIEW);
  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(NO_REVIEW);
  let review;
  try { review = JSON.parse(bytes.toString("utf8")); } catch { throw new Error(NO_REVIEW); }
  if (review === null || typeof review !== "object" || review.version !== 1 || !/^[0-9a-f]{64}$/.test(review.monitor) || !text(review.ai, 200)
    || !Array.isArray(review.remarks) || review.remarks.length > 200 || !review.remarks.every(isRemark)
    || ![review.reviewed, review.notReviewed, review.unsure, review.leftOut, review.noLines].every(names)
    || !Number.isSafeInteger(review.droppedRemarks) || (review.problem !== null && !text(review.problem, 4000))
    || !Array.isArray(review.records) || review.records.length > 100 || !review.records.every(name => /^part-\d+\.json$/.test(name))) throw new Error(NO_REVIEW);
  if (review.commit !== commit) throw new Error("This review belongs to another commit, so AMC wrote no comment.");
  return review;
}

const count = (many, one, more) => `${many} ${many === 1 ? one : more}`;
const list = files => `${files.slice(0, 10).map(escapeMarkdown).join(", ")}${files.length > 10 ? ` and ${files.length - 10} more` : ""}`;
const remarkText = one => `**${one.severity}** ${escapeMarkdown(one.description)}${one.quote === "" ? "" : `\n\n> ${escapeMarkdown(one.quote)}`}`;
const placeOf = one => `${escapeMarkdown(one.file)}${one.line === null ? "" : `, ${one.side === "old" ? "removed line" : "line"} ${one.line}`}`;

/** The text above the comments. `inText` are the remarks that have no line of their own. */
function reviewBody(review, inText) {
  const { remarks, reviewed, notReviewed, unsure, leftOut, noLines, droppedRemarks, records } = review;
  const read = reviewed.filter(file => !unsure.includes(file) || remarks.some(one => one.file === file)).length;
  const lines = [`**AMC review by ${escapeMarkdown(review.ai)}**`,
    `${reviewed.length === 0 && remarks.length === 0 ? "The AI reviewed no file." : read === 0 && remarks.length === 0 ? "The AI wrote no remark." : remarks.length === 0 ? `The AI found nothing to repair in ${count(read, "file", "files")}.` : `${count(remarks.length, "remark", "remarks")} about ${count(read, "file", "files")}.`} An AI wrote this. It is advice; it approves nothing.`];
  if (notReviewed.length > 0) lines.push(`Not reviewed: ${list(notReviewed)}.${review.problem === null ? "" : ` ${escapeMarkdown(review.problem)}`}`);
  if (unsure.length > 0) lines.push(`The AI could not tell about ${list(unsure)}.`);
  if (leftOut.length > 0) lines.push(`Not sent to the AI, because files with such names often hold keys or do not belong to the project: ${list(leftOut)}.`);
  if (noLines.length > 0) lines.push(`There are no lines to read in: ${list(noLines)}.`);
  if (droppedRemarks > 0) lines.push(`AMC left out ${count(droppedRemarks, "remark", "remarks")}, because the quoted words do not stand on the line that the AI named.`);
  const end = records.length === 0 ? "" : ["", "", "<details><summary>Check the record</summary>", "", `The file amc-review of this run holds the signed record of each question. Unpack it and type: \`amc session verify-export part-1.json --expect-monitor ${review.monitor}\``, "",
    "The record was signed with a key made for this run. It shows whether the file was changed afterwards. It does not show that the remarks are right.", "", "</details>"].join("\n");
  let body = lines.join("\n\n"), shown = 0;
  for (const one of inText) {
    const next = `\n\n${placeOf(one)}\n\n${remarkText(one)}`;
    if (body.length + next.length + end.length > MAX_BODY) break;
    body += next; shown += 1;
  }
  if (shown < inText.length) body += `\n\n${count(inText.length - shown, "more remark stands", "more remarks stand")} in review.json.`;
  return body + end;
}

async function postReview({ github, context, file, sha256 }) {
  const pull = context.payload.pull_request;
  const review = readReview(file, sha256, pull.head.sha);
  const placed = review.remarks.filter(one => one.line !== null), rest = review.remarks.filter(one => one.line === null);
  const send = (body, comments) => github.rest.pulls.createReview({ owner: context.repo.owner, repo: context.repo.repo, pull_number: pull.number, commit_id: review.commit, event: "COMMENT", body, comments });
  try {
    await send(reviewBody(review, rest), placed.map(one => ({ path: one.file, line: one.line, side: one.side === "old" ? "LEFT" : "RIGHT", body: remarkText(one) })));
  } catch (error) {
    // GitHub refuses the whole review when it cannot place one comment. Then all remarks stand in the text.
    if (error?.status !== 422 || placed.length === 0) throw error;
    await send(reviewBody(review, review.remarks), []);
  }
}

module.exports = { postReview, readReview, reviewBody };
