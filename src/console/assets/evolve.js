// Agent evolution (HP-37, HP-38): the evolve runs of this workspace and one run in full. Read-only: a run is started with
// amc evolve run, and an improved persona lands only through version approval (amc evolve propose, then Approvals).
import { fill, visible, words, bars, bootPage, card, commandLine, count, el, empty, note, pct, pill, rawRecord, readApi, short, steps, table, when } from "./hpKit.js";

const VERDICTS = {
  IMPROVED: ["Improved", "ok"], NOT_IMPROVED: ["Not improved", "none"], INCONCLUSIVE: ["Inconclusive", "wait"], ABSTAIN: ["No verdict", "none"],
  SAFETY_FAILED: ["Failed the safety suite", "stop"], TEST_SPENT: ["Test cases already used", "wait"]
};
const STATES = { absent: "Not started", open: "Not finished", closed: "Closed, not sealed", sealed: "Finished" };
const RECEIPTS = { signed: ["Signature verifies", "ok"], "signature-does-not-verify": ["Signature does not verify", "stop"], unreadable: ["Cannot be read", "stop"], none: ["No receipt yet", "wait"] };
const APPROVAL = { PENDING: ["Waiting for approval", "wait"], QUORUM_MET: ["Approved", "ok"], DENIED: ["Denied", "stop"], EXPIRED: ["Expired", "none"], CANCELLED: ["Cancelled", "none"], CONSUMED: ["Used", "ok"] };
const START = "amc evolve run --suite <suite> --safety-suite <safety-suite> --persona-file <file>";

const verdictOf = (run) => (run.verdict ? VERDICTS[run.verdict] ?? [words(run.verdict), "none"] : [STATES[run.state] ?? "Not finished", "wait"]);
const approvalPill = (status) => pill(...(APPROVAL[status] ?? [words(status ?? "unknown"), "none"]));

function proposalsCard(proposals) {
  if (proposals.length === 0) return card("Waiting for version approval", commandLine("No new version has been proposed yet. An owner can propose one in a terminal.", "amc evolve propose"));
  return card("Waiting for version approval", table(proposals.map((proposal) => [
    el("a", { href: `./evolve?loop=${encodeURIComponent(proposal.loopId)}`, text: proposal.loopId }),
    proposal.agentId, proposal.derivedPreset?.id ?? "none",
    proposal.approvals.length === 0 ? note("No approval request found", "") : el("span", {}, proposal.approvals.map((approval) => el("span", {}, approvalPill(approval.status), " ",
      el("a", { href: `./approvals?agent=${encodeURIComponent(proposal.agentId)}&approval=${encodeURIComponent(approval.approvalRequestId)}`, text: "open" }), " ")))
  ]), { head: ["Run", "Agent", "New preset", "Approval"] }));
}

async function renderList(app) {
  const data = await readApi("/api/v1/console/evolve/runs");
  const runs = Array.isArray(data.runs) ? data.runs : [];
  if (runs.length === 0) {
    fill(app, card("Runs", empty("Run a comparison to see proposed improvements and test results here.", START)), proposalsCard(data.proposals ?? []));
    return;
  }
  const counts = new Map();
  for (const run of runs) { const [label, tone] = verdictOf(run); counts.set(label, { label, tone, value: (counts.get(label)?.value ?? 0) + 1 }); }
  fill(app, 
    card("Verdicts", bars([...counts.values()], { label: "Evolve runs by verdict" }),
      data.rollbackCheck === "anchored" ? null : note("This machine cannot tell whether an older copy of the evolve records was restored (no local record of them yet).")),
    card("Runs", table(runs.map((run) => {
      const [label, tone] = verdictOf(run);
      const [receipt, receiptTone] = RECEIPTS[run.receipt] ?? [words(run.receipt), "none"];
      return [run.createdAt ? when(run.createdAt) : "not finished", el("a", { href: `./evolve?loop=${encodeURIComponent(run.loopId)}`, text: run.loopId }),
        pill(label, tone), run.agentId ?? "unknown", run.model ? `${run.providerId} ${run.model}` : "unknown", pill(receipt, receiptTone)];
    }), { head: ["When", "Run", "Verdict", "Agent", "Model", "Receipt"] }),
      data.total > runs.length ? note(`${count(data.total - runs.length, "older run is", "older runs are")} not shown.`) : null),
    proposalsCard(data.proposals ?? []));
}

function variantsCard(variants) {
  const ran = variants.filter((variant) => variant.trainPassRate !== null);
  return card("Each variant",
    ran.length ? bars(ran.map((variant) => ({ label: variant.id, value: variant.trainPassRate, text: `${pct(variant.trainPassRate)} on training cases`,
      tone: variant.safetyPassed === false ? "stop" : variant.excluded ? "none" : "ok" })), { label: "Pass rate on training cases per variant", max: 1 }) : null,
    table(variants.map((variant) => [variant.id, variant.parent ?? "none", words(variant.outcome), pct(variant.trainPassRate), `${pct(variant.selectPassRate)} (exploratory)`,
      variant.safetyPassed === null ? "not run" : variant.safetyPassed ? "passed" : "failed", words(variant.excluded ?? variant.refusal ?? "")]),
    { head: ["Variant", "Parent", "Outcome", "Training", "Selection", "Safety", "Set aside because"] }));
}

async function renderRun(app, loopId) {
  const data = await readApi(`/api/v1/console/evolve/runs/${encodeURIComponent(loopId)}`);
  const back = el("p", {}, el("a", { href: "./evolve", text: "All runs" }));
  if (data.receipt === null) {
    fill(app, back, card(`Run ${loopId}`, note(`${STATES[data.state] ?? words(data.state)}. It has no signed receipt yet.`, ""),
      commandLine("Complete it with ", `amc evolve run --loop-id ${loopId} --suite <suite> --safety-suite <safety-suite> --persona-file <file>`, ".")));
    return;
  }
  const receipt = data.receipt;
  const [label, tone] = VERDICTS[receipt.verdict] ?? [words(receipt.verdict), "none"];
  const split = receipt.corpus?.digests ?? {};
  const problems = Array.isArray(data.problems) ? data.problems : [];
  const n = receipt.numbers;
  const runs = await readApi("/api/v1/console/evolve/runs").catch(() => ({ proposals: [] }));
  fill(app, back,
    card(`Run ${loopId}`,
      steps([{ label: `Train ${split.train?.length ?? 0}`, tone: "ok", hint: "cases the editor saw" }, { label: `Select ${split.select?.length ?? 0}`, tone: "ok", hint: "cases that picked the winner (exploratory)" },
        { label: `Test ${split.test?.length ?? 0}`, tone: "ok", hint: "cases kept back for the verdict" }, { label, tone, hint: "the verdict" }], { label: "How the cases were split, and the verdict" }),
      el("p", {}, pill(label, tone), " ", visible(receipt.reason)),
      problems.length === 0 ? note("The signature and the evidence behind this receipt check out.", "status-ok")
        : el("div", { role: "alert" }, note("Do not rely on this receipt: it does not match its evidence.", "status-bad"), el("ul", {}, problems.map((line) => el("li", { text: line })))),
      n ? table([["Test families", n.families], ["Better, worse, the same", `${n.wins}, ${n.losses}, ${n.ties}`], ["Sign test p", n.pValue === null ? "none" : `${n.pValue.toFixed(4)} against ${n.alpha}`],
        ["Pass rate on test", `baseline ${pct(n.baselinePassRate)}, candidate ${pct(n.candidatePassRate)}`]], { caption: "Test numbers" }) : null,
      note(receipt.note), note(`Isolation: ${words(receipt.isolation).toLowerCase()}. Anyone with this computer account's file access can read the held-out cases.`)),
    variantsCard(Array.isArray(receipt.variants) ? receipt.variants : []),
    receipt.candidate ? card("Candidate persona", note("Text the editor model wrote. Read it as untrusted text; it runs only after version approval."),
      el("pre", { class: "scroll", tabindex: "0", style: "white-space:pre-wrap", text: visible(receipt.candidate.persona) })) : null,
    proposalsCard((runs.proposals ?? []).filter((proposal) => proposal.loopId === loopId)),
    card("The full record", note(`Receipt digest: ${short(data.signatureDigest)}`), commandLine("In a terminal: ", `amc evolve show ${loopId}`), rawRecord(receipt)));
}

void bootPage(async (app) => {
  const loop = new URLSearchParams(window.location.search).get("loop");
  if (loop) await renderRun(app, loop);
  else await renderList(app);
});
