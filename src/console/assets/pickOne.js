// A list in the place of an inner number that a person would have to copy: date and name, newest first. The field with the
// number stays for people who show the details, and both always hold the same value.
import { apiGet } from "./api.js";
import { stamp } from "./home/facts.js";
import { plainCode } from "./plainError.js";

/**
 * @param {HTMLInputElement | null} field the field with the number
 * @param {string} label the question that the list answers
 * @param {readonly { value: string, name: string, at?: number, when?: string }[]} rows newest first, or as they come when they have no date. `when` stands before the date, such as "until"
 * @param {string} none what the page says when there is nothing to choose
 */
export function pickOne(field, label, rows, none) {
  if (!field) return;
  const before = field.previousPick, box = before ?? document.createElement("label"), select = document.createElement("select");
  const option = (value, words) => Object.assign(document.createElement("option"), { value, textContent: words });
  const name = ({ at, when, name: words }) => at ? `${when ? when + " " : ""}${stamp(at)} · ${words}` : words;
  const typed = option("", "The one you typed");
  typed.hidden = true;
  select.append(option("", rows.length ? "Choose one" : none), ...rows.map(row => option(row.value, name(row))), typed);
  select.disabled = rows.length === 0;
  if (field.dataset.roles) select.dataset.roles = field.dataset.roles;
  // A hidden field that must be filled would stop the form without a word, so the list asks for it.
  select.required = field.dataset.must === "1" || field.required;
  if (field.required) { field.required = false; field.dataset.must = "1"; }
  box.replaceChildren(label + " ", select);
  if (!before) {
    const own = field.closest("label");
    own.before(box);
    own.classList.add("pro");
    field.previousPick = box;
    field.addEventListener("input", () => field.showPick());
  }
  field.showPick = () => { typed.value = field.value.trim(); select.disabled = false; select.value = field.value.trim(); };
  if (field.value) field.showPick();
  select.addEventListener("change", () => { field.value = select.value; field.dispatchEvent(new Event("change", { bubbles: true })); });
}

/** The requests of an agent that people approved and nobody used yet. */
export async function pickApproval(field, agentId, label = "Approval") {
  const none = "No approved request waits to be used";
  try {
    const { integrity, requests } = await apiGet(`/approvals/requests?${new URLSearchParams({ agentId, status: "QUORUM_MET" })}`);
    if (!integrity?.valid) return;
    pickOne(field, label, requests.map(row => ({ value: row.approvalRequestId, at: row.createdTs, name: `${row.planReview ? "Look at a plan" : plainCode(row.actionClass)}, ${row.decisionCount} ${row.decisionCount === 1 ? "answer" : "answers"}` })), none);
  } catch { /* The field with the number stays as it is. */ }
}

/** The teams and groups of this workspace. */
export async function pickTeam(field) {
  try {
    const { tree } = await apiGet("/org");
    if (Array.isArray(tree)) pickOne(field, "Team or group", tree.map(({ nodeId, name }) => ({ value: nodeId, name })), "No team is set up yet");
  } catch { /* The field with the number stays as it is. */ }
}
