// Signing an approval decision in the console (HP-40, docs/ELECTRONIC_SIGNATURES.md "Signing in Studio"). The person
// picks the decision, writes the reason and picks the meaning; the console fetches the exact statement Studio will sign
// for those three and shows it in full; only then is the password asked for. The decision is posted with the request
// digest the statement names. The password goes from the field straight into the request body, is never kept in a
// variable, a closure or storage, and the field is emptied as soon as the request returns, whatever the answer.
// A wrong password answers 403, which does not sign anyone out; 409 and 429 are shown in Studio's own words.
import { apiGet, apiPost } from "./api.js";
import { el, note, visible } from "./hpKit.js";
import { refusal } from "./approvals/refusals.js";
import { plainErrorText } from "./plainError.js";

const DECISIONS = [["APPROVE_EXECUTE", "Approve"], ["APPROVE_SIMULATE", "Approve as a dry run only"], ["DENY", "Deny"]];
const MEANINGS = [["approval", "Approval"], ["review", "Review"], ["responsibility", "Responsibility"], ["authorship", "Authorship"]];
const ORG_MEANING = /^org:[a-z0-9][a-z0-9-]{0,62}$/;

/** Studio's own sentence for a refusal it explains (403, 409, 429); other failures in the console's plain words. */
const refusalText = (error) => refusal(error) || ([403, 409, 429].includes(error?.status) && typeof error?.message === "string" && error.message ? error.message : plainErrorText(error));

export function signatureRequirementText(requirement) {
  if (!requirement) return "This request does not require a signature; signing records one anyway.";
  const meanings = Array.isArray(requirement.meanings) ? requirement.meanings
    .filter((meaning) => typeof meaning?.label === "string" && typeof meaning?.id === "string")
    .map(({ label, id }) => `${visible(label)} (${visible(id)})`) : [];
  return meanings.length
    ? `This request needs a signature with one of these meanings: ${meanings.join(", ")}.`
    : "This request needs a signature.";
}

function select(name, options, label) {
  return el("label", {}, el("span", { class: "muted", text: label }),
    el("select", { name }, options.map(([value, text]) => el("option", { value, text }))));
}

/** The step after the statement is shown: the password and the button that signs. */
function passwordStep(form, choice, statement, onDone, projectVote) {
  // The digest the reviewer saw on the row when it has one (Studio accepts it or the binding digest the statement names).
  const reviewedDigest = /^[0-9a-f]{64}$/.test(choice.reviewedDigest ?? "") ? choice.reviewedDigest : statement.requestBindingDigest;
  const status = form.querySelector("[data-sign-status]");
  const password = el("input", { type: "password", name: "esign-password", autocomplete: "current-password", maxlength: "1024", required: true });
  const submit = el("button", { type: "submit", text: "Sign and record the decision" });
  const step = el("div", { class: "row wrap", "data-sign-password": "" },
    el("label", {}, el("span", { class: "muted", text: "Your password (asked again for every signature)" }), password), submit);
  form.querySelector("[data-sign-password]")?.remove();
  if (form.elements.reason.id === "d-sign-reason") password.id = "d-sign-password";
  status.before(step);
  password.focus();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled || !form.isConnected) return;
    if (!password.value) { status.className = "status-bad"; status.textContent = "Type your password to sign. Nothing was sent."; password.focus(); return; }
    form.querySelectorAll("input, select, button").forEach(control => { control.disabled = true; });
    status.className = "muted";
    status.textContent = "Signing…";
    const input = {
      decision: choice.decision, reason: choice.reason, expectedRequestDigestSha256: reviewedDigest,
      esign: { meaning: choice.meaning, statementSha256: statement.statementSha256, password: password.value }
    };
    try {
      const out = await (projectVote ? projectVote.submit(choice.approvalId, input) : apiPost(`/approvals/requests/${encodeURIComponent(choice.approvalId)}/decide`, input));
      status.className = "status-ok";
      status.textContent = out?.signature?.manifestation ? `Signed and recorded: ${visible(out.signature.manifestation)}` : "The decision was recorded.";
      form.querySelectorAll("input, select, button").forEach((control) => { control.disabled = true; });
      onDone?.(status.textContent, choice.approvalId);
    } catch (error) {
      status.className = "status-bad";
      status.textContent = `${refusalText(error)}${error?.status === 409 && !refusal(error) ? " Show the statement again before you sign." : ""}`;
      form.querySelectorAll("input, select, button").forEach(control => { control.disabled = false; });
    } finally {
      input.esign.password = "";
      password.value = "";
    }
  };
}

/**
 * Opens the signing form under `anchor` for approval `approvalId` of `agentId`. `onDone` runs after a recorded decision
 * (the inbox redraws itself); `onClose` after Cancel (the inbox redraws if activity arrived while the form was open).
 * One form at a time.
 */
function openSignForm(anchor, { approvalId, agentId, reviewedDigest, approveOffered, onDone, onClose, returnFocus, projectVote }) {
  anchor.parentElement?.querySelector(":scope > .approval-sign")?.remove();
  const choices = DECISIONS.filter(([value]) => value === "DENY" || (approveOffered && !(projectVote && value === "APPROVE_SIMULATE")));
  const statementBox = el("div", { "data-sign-statement": "" });
  const status = el("p", { class: "muted", role: "status", "aria-live": "polite", "data-sign-status": "" });
  const show = el("button", { type: "button", class: "secondary", text: "Show what I will sign" });
  const cancel = el("button", { type: "button", class: "secondary", text: "Cancel" });
  const form = el("form", { class: "approval-sign card", "aria-label": "Sign this decision", novalidate: true },
    el("h3", { text: "Sign this decision" }),
    note("A signature records who decided, what the decision means, and the statement below, in the signed evidence. Your password is checked again; it is not kept."),
    el("div", { class: "row wrap" }, select("decision", choices, "Decision"), select("meaning", MEANINGS, "What your signature means"),
      el("label", {}, el("span", { class: "muted", text: "Or a meaning your organisation's policy names (org:…)" }), el("input", { name: "orgMeaning", maxlength: "70", placeholder: "org:qa-release" }))),
    el("label", {}, el("span", { class: "muted", text: "Reason (kept in the signed record)" }), el("input", { name: "reason", maxlength: "1000", required: true })),
    el("div", { class: "row wrap" }, show, cancel), statementBox, status);
  const choiceOf = () => {
    const org = form.elements.orgMeaning.value.trim();
    return { approvalId, reviewedDigest, decision: form.elements.decision.value, reason: form.elements.reason.value.trim(), meaning: org || form.elements.meaning.value, org };
  };
  // Changing any choice after the statement was shown takes the statement and the password step away: they no longer match.
  form.addEventListener("input", (event) => {
    if (event.target.name === "esign-password") return;
    statementBox.replaceChildren();
    form.querySelector("[data-sign-password]")?.remove();
    form.onsubmit = beforeStatement;
  });
  // Enter before the statement is shown does what "Show what I will sign" does; it never decides anything.
  const beforeStatement = (event) => { event.preventDefault(); if (!show.disabled) show.click(); };
  form.onsubmit = beforeStatement;
  cancel.addEventListener("click", () => { form.remove(); (returnFocus ?? anchor).focus?.(); onClose?.(); });
  form.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.preventDefault(); cancel.click(); } });
  show.addEventListener("click", async () => {
    // Never ask for a password on a network HTTP page, even if an intermediary offers a statement.
    const local = location.protocol === "http:" && (/^127(?:\.\d{1,3}){3}$/.test(location.hostname)
      || ["localhost", "[::1]"].includes(location.hostname));
    if (!globalThis.isSecureContext || !(location.protocol === "https:" || local)) {
      status.className = "status-bad";
      status.textContent = "Use HTTPS or open Studio on this computer to sign a decision.";
      return;
    }
    const choice = choiceOf();
    if (!choice.reason) { status.className = "status-bad"; status.textContent = "Write the reason first: it is part of what you sign."; form.elements.reason.focus(); return; }
    if (choice.org && !ORG_MEANING.test(choice.org)) { status.className = "status-bad"; status.textContent = "An organisation meaning looks like org:qa-release."; form.elements.orgMeaning.focus(); return; }
    show.disabled = true;
    status.className = "muted";
    status.textContent = "Fetching the statement…";
    try {
      const query = new URLSearchParams({ meaning: choice.meaning, decision: choice.decision, reason: choice.reason });
      const statement = await apiGet(`/api/approvals/${encodeURIComponent(agentId)}/${encodeURIComponent(approvalId)}/signing-statement?${query}`);
      if (typeof statement?.statement !== "string" || !/^[0-9a-f]{64}$/.test(statement.statementSha256 ?? "") || !/^[0-9a-f]{64}$/.test(statement.requestBindingDigest ?? "")) {
        throw new Error("Studio returned a statement this page cannot read. Nothing was signed.");
      }
      if (anchor.hasAttribute("data-reviewed-binding") && reviewedDigest !== statement.requestBindingDigest)
        throw Object.assign(new Error("It changed while you were reading. Open it again."), { status: 409 });
      if (projectVote && reviewedDigest !== statement.requestBindingDigest) throw new Error("The plan request changed. Open the current review before signing.");
      if (projectVote && !(await projectVote.pending(approvalId))) throw new Error("The review changed. Open the current plan before signing.");
      if (!form.isConnected) return;
      if (JSON.stringify(choice) !== JSON.stringify(choiceOf())) throw new Error("Your decision changed. Check the new statement before signing.");
      statementBox.replaceChildren(
        el("p", { text: "You are signing exactly this statement:" }),
        el("pre", { class: "scroll", tabindex: "0", style: "white-space:pre-wrap", text: visible(statement.statement) }),
        note(signatureRequirementText(statement.requirement)),
        el("ul", { class: "muted" }, (Array.isArray(statement.limits) ? statement.limits : []).map((line) => el("li", { text: line }))));
      status.textContent = "";
      passwordStep(form, choice, statement, onDone, projectVote);
    } catch (error) {
      status.className = "status-bad";
      status.textContent = refusalText(error);
    } finally {
      show.disabled = false;
    }
  });
  if (anchor.hasAttribute("data-reviewed-binding")) {
    for (const field of form.querySelectorAll("[name]")) field.id = "d-sign-" + field.name;
  }
  anchor.insertAdjacentElement("afterend", form);
  form.elements.reason.focus();
}

/** Binds every "Sign…" button (data-sign; data-sign-approve="1" where the row offers Approve) in `root`; the row holder carries data-agent and data-digest. */
export function bindSignButtons(root, onDone, onClose, projectVote) {
  root.querySelectorAll("button[data-sign]").forEach((button) => {
    button.addEventListener("click", () => {
      const holder = button.closest("[data-agent]") ?? button;
      openSignForm(holder, { approvalId: button.getAttribute("data-sign"), agentId: holder.getAttribute("data-agent") || "default",
        reviewedDigest: holder.getAttribute("data-digest") || "", approveOffered: button.getAttribute("data-sign-approve") === "1", onDone, onClose, projectVote, returnFocus: button });
    });
  });
}
