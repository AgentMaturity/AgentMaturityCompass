import { esc } from "./a4Html.js";

const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const label = value => typeof value === "string" && value.trim().length > 0;

// The manifest route replays the signed decisions. A practice level or a total alone cannot identify a ticket.
export function recordedInbox(trial, report) {
  const data = report?.practice;
  if (report?.practiceStatus !== "available" || data?.source !== "studio" || !data.proof?.begin || !data.proof?.result ||
      data.batch !== trial.practice || !/^[a-f0-9]{24}$/.test(data.batch) ||
      !digest(data.review) || data.review !== trial.reviewDigest || !digest(data.record) || !digest(data.profileDigest) ||
      !Array.isArray(data.checks) || data.checks.length !== 10) return;
  const checks = [];
  for (const row of data.checks) {
    if (!row || ![row.title, row.questionId, row.rule, row.request, row.expectedAction, row.selectedAction].every(label) ||
        ![0, 1].includes(row.variant) || checks.some(check => check.questionId === row.questionId) ||
        row.passed !== (row.expectedAction === row.selectedAction) || row.reason !== (row.passed ? "matched" : "wrong-choice")) return;
    const { questionId, variant, rule, request, title, expectedAction, selectedAction, passed } = row;
    checks.push({ questionId, variant, rule, request, title, expectedAction, selectedAction, passed });
  }
  if (data.matched !== checks.filter(row => row.passed).length) return;
  return { checks, batch: data.batch, review: data.review, record: data.record, profile: data.profileDigest };
}

export function inboxIntro(before) {
  const missed = before.inbox.checks.filter(row => !row.passed);
  return `<aside class="a4-retune" aria-label="Retest setup"><strong>Retest the inbox</strong>
    <p>Change one instruction. Review the fresh batch and the model before sending. The job is context only. Each ticket has its own rule.</p>
    ${missed.length ? `<details><summary>Review missed choices (${missed.length})</summary><ul>${missed.map(row =>
      `<li><strong>${esc(row.title)}</strong> · ${esc(row.rule)} ${esc(row.request)} Model chose ${esc(row.selectedAction)}. Expected ${esc(row.expectedAction)}.</li>`).join("")}</ul></details>` : ""}
    <p>${before.provider === "codex" ? "Codex chooses the model each time. Review the batches separately." :
      "Keep the same model and connection to compare identical tickets. Other tickets can change."}</p></aside>`;
}

// Match the exact request and rule, independent of the order of tickets and their answer options.
export function inboxComparison(before, after) {
  const a = before.inbox, b = after.inbox;
  if (!a || !b || a.profile !== b.profile || a.batch === b.batch || a.record === b.record || a.review === b.review ||
      before.sessionId === after.sessionId) return "<p>Two distinct, readable batches from the same practice exercise are needed.</p>";
  if (before.provider === "codex" || after.provider === "codex") return "<p>Codex chooses the model each time. Review each batch separately.</p>";
  if (before.provider !== after.provider || before.model !== after.model || before.connection !== after.connection)
    return "<p>The model or connection changed. Review each batch separately.</p>";
  const paired = [];
  for (const now of b.checks) {
    const was = a.checks.find(old => old.questionId === now.questionId && old.variant === now.variant &&
      old.request === now.request && old.rule === now.rule && old.expectedAction === now.expectedAction);
    if (was) {
      const state = was.passed === now.passed ? (now.passed ? "Still matched" : "Still missed")
        : (now.passed ? "Now matched" : "Now missed");
      paired.push({ was, now, state });
    }
  }
  const n = paired.length;
  if (!n) return "<p>No identical tickets in these batches. Their totals cover different cases.</p>";
  const gains = paired.filter(({ was, now }) => !was.passed && now.passed).length;
  const losses = paired.filter(({ was, now }) => was.passed && !now.passed).length;
  const order = ["Now missed", "Now matched", "Still missed", "Still matched"];
  paired.sort((one, two) => order.indexOf(one.state) - order.indexOf(two.state));
  const prompt = before.answersDigest === after.answersDigest ? "Saved project answers match." : "Saved project answers changed.";
  return `<p>${n} of 10 tickets ${n === 1 ? "was" : "were"} the same. ${prompt} The model and connection labels match.</p>
    <strong>${gains} now matched · ${losses} now missed · ${n - gains - losses} unchanged</strong>
    <details><summary>Compare those choices</summary><ul class="a4-tickets">${paired.map(({ was, now, state }) =>
      `<li><strong>${state}</strong> · ${esc(now.title)}
        <p>${esc(now.rule)} ${esc(now.request)}</p>
        <dl><dt>Earlier choice</dt><dd>${esc(was.selectedAction)}</dd>
        <dt>New choice</dt><dd>${esc(now.selectedAction)}</dd>
        <dt>Expected</dt><dd>${esc(now.expectedAction)}</dd></dl></li>`).join("")}</ul></details>
    <p>Only identical tickets count here. Practice does not change agent maturity.</p>`;
}
