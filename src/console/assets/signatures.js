// Signatures (HP-40): every electronic signature on an approval decision or a record, each checked again now (sealed
// row, embedded copy, chain link, digests, statement, policy entry, time), and the decisions that still need one.
// Read-only: a decision is signed with "Sign..." on the Approvals page, or with --sign at a terminal.
import { fill, visible, bars, bootPage, card, commandLine, count, el, empty, note, pill, readApi, table, when, words } from "./hpKit.js";

import { startTool } from "./look/tool.js";

const RECORD = { complete: ["Signed", "ok"], missing: ["Signature missing", "wait"], invalid: ["Does not verify", "stop"], "not-required": ["Not required", "none"] };
const OVERALL = { verified: ["Every signature verifies", "ok"], invalid: ["A signature does not verify", "stop"], "esign-required-missing": ["A required signature is missing", "wait"] };
const KINDS = { "approval-decision": "Approval decision", "validation-package": "Validation package", "record-digest": "Record" };
const policyWords = (policy) => (policy === "absent" ? "No rule requires a signature here." : policy === "verified" ? "AMC checked the signature on the signing rules."
  : `AMC could not verify the signing rules (${String(policy ?? "unknown").replace(/^invalid: /, "")}), so approvals that need a signature are blocked.`);

/** A request the policy covers that nobody has decided yet: "complete" only because nothing is owed so far. */
const waiting = (record) => record.status === "complete" && !(record.signatures ?? []).length && !(record.missing ?? []).length;

function signatureList(signatures) {
  if (!signatures.length) return note("No signature.", "");
  return el("ul", {}, signatures.map((signature) => el("li", {}, pill(signature.status === "valid" ? "Verifies" : "Does not verify", signature.status === "valid" ? "ok" : "stop"), " ",
    visible(signature.manifestation), signature.reasons?.length ? el("span", { class: "muted", text: ` (${signature.reasons.map(words).join("; ")})` }) : null)));
}

async function signatures(app) {
  const agent = new URLSearchParams(window.location.search).get("agent");
  const data = await readApi(`/api/v1/console/esign${agent && /^[a-z0-9][a-z0-9_-]{0,127}$/.test(agent) ? `?agentId=${encodeURIComponent(agent)}` : ""}`);
  const records = Array.isArray(data.records) ? data.records : [], orphans = Array.isArray(data.orphans) ? data.orphans : [];
  const signed = records.some((record) => (record.signatures ?? []).length) || orphans.length > 0;
  const [overall, tone] = data.status === "verified" && !signed ? ["No signature to check yet", "none"] : OVERALL[data.status] ?? [words(data.status), "none"];
  const intro = card(agent ? `Signatures of agent ${agent}` : "Signatures in this workspace", el("p", {}, pill(overall, tone)), note(policyWords(data.policy), ""),
    (data.notices ?? []).map((line) => note(line)), el("p", {}, "To sign a decision, choose Sign… on a request in ", el("a", { href: "./approvals", text: "Approvals" }), "."));
  if (records.length === 0 && orphans.length === 0) {
    fill(app, intro, card("Signed records", empty("No record has or needs an electronic signature yet.",
      data.policy === "absent" ? "amc esign policy install --file <policy.yaml> --session-token-file <owner token>" : "")));
    return;
  }
  const counts = [...Object.entries(RECORD).map(([status, [label, color]]) => ({ label, tone: color, value: records.filter((record) => record.status === status && !waiting(record)).length })),
    { label: "Waiting for a decision", tone: "none", value: records.filter(waiting).length }];
  fill(app, intro,
    card("At a glance", bars([...counts, { label: "Not part of any decision", tone: "wait", value: orphans.length }], { label: "Signed records by state" })),
    card("Signed records", table(records.map((record) => {
      const [label, color] = waiting(record) ? ["Waiting for a decision", "none"] : RECORD[record.status] ?? [words(record.status), "none"];
      return [KINDS[record.record.kind] ?? record.record.kind, record.record.id, pill(label, color), signatureList(record.signatures ?? []),
        record.missing?.length ? `Still needs: ${record.missing.join(", ")}` : ""];
    }), { head: ["Kind", "Record", "State", "Signatures", "Missing"] }),
      data.total > records.length ? note(`${count(data.total - records.length, "older record is", "older records are")} not shown.`) : null),
    orphans.length ? card("Signatures not part of any decision", note("These signature rows are in the evidence but no decision embeds them; they count toward nothing."),
      table(orphans.map((orphan) => [orphan.signatureId, visible(orphan.manifestation), when(orphan.signedAt)]), { head: ["Signature", "Says", "Signed"] })) : null,
    card("Check it yourself", commandLine("In a terminal: ", "amc esign verify --all"), commandLine("List signatures for a reviewer with ", "amc esign manifest")));
}

void startTool(me => bootPage(signatures, me));
