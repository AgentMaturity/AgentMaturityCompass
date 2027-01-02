import { esc } from "./a4Html.js";
import { originalExample } from "./a4Repeat.js";
import { replyRuleLabels } from "./a4TrialChecks.js";
import { reviewText } from "./a4TrialText.js";
import { mentionsRecord } from "./a4RecordHint.js";
import { activeDraft } from "./a4Who.js";
import { inboxComparison, inboxIntro, recordedInbox } from "./a4InboxRetest.js";

export const verifiedTask = task => ["externally-anchored", "anchored-prefix"].includes(task?.verification);
export const replyText = events => events.filter(event => event.kind === "assistant").map(event => event.text).join("");

export function singleTurn(task, events, incomplete) {
  return !!task.sessionId && task.history?.status === "authenticated" && task.turnEndReason === "complete" &&
    task.tools === "none" && task.revision === 1 && task.maxSteps === 1 && !incomplete &&
    events.some(event => event.kind === "user") && !events.some(event => event.kind.startsWith("tool"));
}

// In-memory only. This is a new experiment, never the signed shortcut to an unchanged setup.
export function retainCase(project, task, events, { latest, report, incomplete }) {
  const trial = task.trial;
  if (!trial || trial.approvedPlan || task.archived || task.provider === "stub" || !task.model ||
      task.state !== "closed" || task.droppedEvents > 0 || !singleTurn(task, events, incomplete) ||
      !verifiedTask(task) || !/^[0-9a-f]{64}$/.test(task.taskId) || !activeDraft(latest) ||
      project.projectId !== latest.projectId || project.agentId !== latest.agentId ||
      task.agentId !== latest.agentId || trial.projectId !== latest.projectId ||
      !trial.answersDigest || trial.answersDigest !== latest.aspireAnswersDigest ||
      trial.packDigest !== (latest.industryPack?.digest ?? null)) return;
  const { checksDigest, packDigest, projectId, connection, contextDigest, answersDigest } = trial;
  const { agentId, taskId, provider, model, sessionId } = task;
  const identity = { agentId, taskId, sessionId, projectId, packDigest, provider, model, connection, answersDigest };
  if (trial.practice) {
    if (checksDigest || !connection || !provider || events.filter(row => row.kind === "user").length !== 1 || !replyText(events)) return;
    const inbox = recordedInbox(trial, report);
    return inbox ? { ...identity, inbox } : undefined;
  }
  const example = originalExample(events), reply = replyText(events);
  if (!example || !reply) return;
  const check = report?.replyCheck;
  const rules = checksDigest && report?.replyRulesSha256 === checksDigest && ["passed", "did-not-pass"].includes(check?.status) ?
    check.rules : undefined;
  return { ...identity, example, reply, rules, checksDigest, contextDigest, prompt: events.find(event => event.kind === "user").text };
}

// Rule wording is private. Recover it only from this review or the pack, and only after checking its signed digest.
export async function retestRules(source, candidates) {
  if (!source.checksDigest || !source.rules) return;
  const { replyRuleFile, exactReplyBytes } = await import("./a4LocalChecks.js");
  for (const candidate of candidates) {
    if (!candidate) continue;
    const text = new TextDecoder().decode(replyRuleFile(candidate));
    if (await exactReplyBytes(text, source.checksDigest)) return candidate;
  }
}

export function retestIntro(before, checks) {
  if (before.inbox) return inboxIntro(before);
  return `<aside class="a4-retune" aria-label="Retest setup"><strong>Retest this case</strong>
    <p>Change one instruction, then review the model, input and checks. Keep the input and checks identical to compare results.</p>
    <p>${checks ? "The earlier text checks matched the signed record. They are filled in under Check the reply automatically."
      : before.checksDigest ? "The earlier checks could not be recovered. Enter them again to compare." : "The earlier reply had no automatic checks. Choose some for future comparisons."}</p>
    <details><summary>Earlier input and reply</summary><p>${reviewText(before.example)}</p><p>${reviewText(before.reply)}</p></details></aside>`;
}

function sameRules(before, after) {
  return !!before.checksDigest && before.checksDigest === after.checksDigest && Array.isArray(before.rules) && before.rules.length > 0 &&
    before.rules.length === after.rules?.length && before.rules.every(({ kind, passed }, i) =>
      Object.hasOwn(replyRuleLabels, kind) && typeof passed === "boolean" && after.rules[i].kind === kind && typeof after.rules[i].passed === "boolean");
}

export function retestComparison(before, after) {
  if (!before) return "";
  if (!after || before.projectId !== after.projectId || before.agentId !== after.agentId || before.packDigest !== after.packDigest ||
      before.taskId === after.taskId) return '<p class="try-warn">AMC could not match two verified runs for this project. No retest comparison is available.</p>';
  const earlier = `<a href="./a4?try=1&amp;project=${encodeURIComponent(before.projectId)}&amp;task=${encodeURIComponent(before.taskId)}">Open earlier run</a>`;
  if (before.inbox || after.inbox) return `<section class="try-assess" id="trialRetest"><h4>Retest · fictional inbox</h4>
    ${inboxComparison(before, after)}${earlier}</section>`;
  if (before.example !== after.example || !sameRules(before, after)) return `<section class="try-assess" id="trialRetest">
    <h4>No like-for-like comparison</h4><p>${before.example !== after.example ? "The fictional input changed." :
      "The text rules changed or one signed check is unavailable."} Review each reply separately.</p>${earlier}</section>`;
  const summary = rows => `${rows.filter(row => row.passed).length} of ${rows.length}`;
  const changed = (passed, label) => {
    const rules = after.rules.filter((row, index) => row.passed === passed && before.rules[index].passed !== passed);
    return rules.length ? `<p><strong>${label}</strong> · ${rules.map(row => esc(replyRuleLabels[row.kind])).join(", ")}</p>` : "";
  };
  const instructions = before.prompt !== after.prompt || before.contextDigest !== after.contextDigest;
  const connection = before.provider !== after.provider || before.model !== after.model || before.connection !== after.connection;
  return `<section class="try-assess" id="trialRetest"><h4>Retest · text rules passed</h4>
    <strong class="a4-retest-count">${summary(before.rules)} → ${summary(after.rules)}</strong>
    <p>Same fictional input and rules. ${instructions ? "Instructions changed." : "Recorded instructions match."}
    ${connection ? "The selected model or connection changed." : "The model and connection labels match."}</p>
    ${changed(true, "Now passing")}${changed(false, "Now missing")}
    ${mentionsRecord(before.reply) || mentionsRecord(after.reply) ? '<p class="try-warn">Check the apparent evidence ID before using either answer.</p>' : ""}
    <p>AMC compared two signed text checks on this page. Results can vary. Review the facts separately. This does not measure maturity.</p>
    <details><summary>Earlier reply</summary><p>${reviewText(before.reply)}</p></details>${earlier}</section>`;
}
