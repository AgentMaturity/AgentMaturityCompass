import { applyRoleGates } from "./api.js";
import { firstScreen } from "./chat/surfaces/first.js";
import { renderPassportCard } from "./components/passportCard.js";
import { renderBadgeChip } from "./components/badgeChip.js";
import { stamp } from "./home/facts.js";
import { codeWords, moreInfo, noticeChip } from "./pageKit.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function tile(label, value) {
  return `<div><div class="muted">${esc(label)}</div><div class="tile-value">${value}</div></div>`;
}

async function loadPassportData(params) {
  const [status, exportsRes, cacheRes, agentsRes] = await Promise.all([
    params.apiGet("/status").catch(() => null),
    params.apiGet("/passport/exports").catch(() => ({ exports: [] })),
    params.apiGet(`/passport/cache/latest?scope=agent&id=${encodeURIComponent(params.currentAgent())}`).catch(() => ({ passport: null })),
    params.apiGet("/agents").catch(() => ({ agents: [] }))
  ]);
  const agents = Array.isArray(agentsRes?.agents) ? agentsRes.agents : [];
  // Each agent's latest passport, read only (C-01): the badge route makes a passport when none exists, so it is not used here.
  const badges = await Promise.all(agents.slice(0, 20).map((agent) => String(agent?.id ?? "")).filter(Boolean).map(async (agentId) => {
    const row = await params.apiGet(`/passport/cache/latest?scope=agent&id=${encodeURIComponent(agentId)}`).catch(() => null);
    return { agentId, label: row?.passport?.status?.label ?? null };
  }));
  return {
    status,
    exports: Array.isArray(exportsRes?.exports) ? exportsRes.exports : [],
    cache: cacheRes?.passport ?? null,
    badges
  };
}

const level = ({ maturity }) => typeof maturity?.overall === "number" ? `${maturity.overall.toFixed(1)} of 5` : "No level yet";
const outOf100 = (value) => typeof value === "number" ? String(Math.round(value)) : "Not measured yet";

/** What AMC found in a file from somebody else, in one sentence. */
function found({ ok, signedHere, errors = [], report }) {
  const codes = errors.map(({ code }) => code), signers = report?.issuerAdmission?.signatures ?? [];
  if (signedHere) return "This folder signed this passport, and nobody changed it since.";
  if (ok) return "Nobody changed this passport since it was signed, and you trust its signer.";
  if (codes.includes("PASSPORT_REVOKED")) return "This passport was taken back. Ask the sender for a new one.";
  if (codes.length > 0) return codes.every((code) => code === "PASSPORT_EXPIRED") ? "This passport has run out. Ask the sender for a new one."
    : "This file does not pass the check. Somebody changed it, or it is no passport. Ask the sender for it again.";
  return signers.every(({ status }) => status === "admitted" || status === "not-pinned")
    ? "Nobody changed this passport since it was signed. AMC does not know its signer, so ask the sender whether it is theirs."
    : "You do not trust the signer of this passport. Ask the sender before you use it.";
}

/** The part "Check one that I got" stands in the page itself (pages/passport.html), so that a link leads to it at once. */
function takeFiles(apiPost) {
  const pick = document.getElementById("passFile"), says = document.getElementById("passSays");
  if (!pick || pick.dataset.ready) return;
  applyRoleGates(pick.parentElement);
  pick.dataset.ready = "yes";
  pick.addEventListener("change", async () => {
    const [file] = pick.files;
    if (!file) return;
    if (file.size === 0 || file.size > 700_000) {
      says.textContent = file.size === 0 ? "This file is empty. Ask the sender for it again." : "This file is too large for a passport.";
      pick.value = ""; // the same file can be chosen again
      return;
    }
    says.textContent = "AMC checks the file now.";
    pick.disabled = true;
    try {
      const data = btoa(Array.from(new Uint8Array(await file.arrayBuffer()), (one) => String.fromCharCode(one)).join(""));
      const out = await apiPost("/passport/verify", { data }).catch((error) => { if (error.status === 422 && error.data) return error.data; throw error; });
      const passport = (out.errors ?? []).every(({ code }) => code === "PASSPORT_EXPIRED" || code === "PASSPORT_REVOKED") ? out.passport : null, signer = out.report?.issuerAdmission?.signatures?.[0]?.keyId;
      says.innerHTML = `<p><strong>${esc(found(out))}</strong></p>${passport ? `<dl class="s-facts">${[["Made", stamp(passport.generatedTs)], ["Good until", passport.expiresTs ? stamp(passport.expiresTs) : "Not said"], ["Level", level(passport)]]
        .map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("")}<div><dt>What it says</dt><dd>${renderBadgeChip({ status: passport.status?.label })}</dd></div></dl>` : ""}
        ${signer ? `<p class="muted pro">Key of the signer: <code>${esc(signer)}</code></p>` : ""}`;
    } catch (error) { says.textContent = String(error); }
    pick.disabled = false;
    pick.value = "";
  });
}

export async function renderPassportPage(params) {
  const agent = params.currentAgent();
  takeFiles(params.apiPost);
  await firstScreen(document.getElementById("first"), "passport", agent, { to: { "Check one that I got": `./passport${globalThis.location?.search ?? ""}#check` }, after: () => renderPassportPage(params) });
  params.root.innerHTML = params.card("Passport", "<p aria-busy=\"true\">Reading the passports…</p>");
  const { status, cache: passport, badges, exports: made } = await loadPassportData(params);
  const reasons = (passport?.status?.reasons ?? []).map(codeWords).join(", "), risks = Object.values(passport?.strategyFailureRisks ?? {}).filter((row) => typeof row === "number");
  params.root.innerHTML = [
    status?.passport?.policySignatureValid === false ? "<div class='card status-bad'><strong>The rules for passports in this folder do not pass their check.</strong> Somebody changed them without a signature.</div>" : "",
    passport ? params.card("What stands in it", `
      ${noticeChip("Signed by this folder alone", "This folder signs each passport about its own agent, with its own clock. Nobody outside checked it.")}
      ${moreInfo("What the signature shows", "<p>The signature shows who made it and that it has not changed since. It does not make the level true.</p>")}
      <div class="grid">
        ${tile("What it says", renderBadgeChip({ status: passport.status?.label }))}
        ${tile("Level", esc(level(passport)))}
        ${tile("Tests passed, of 100", esc(outOf100(passport.checkpoints?.lastAssuranceCert?.riskAssuranceScore)))}
      </div>
      <div class="pro"><div class="grid">
        ${tile("Value, of 100", esc(outOf100(passport.valueDimensions?.valueScore)))}
        ${tile("Risk, of 100", esc(risks.length === 0 ? "Not measured yet" : outOf100(risks.reduce((sum, row) => sum + row, 0) / risks.length)))}
      </div>${reasons ? `<p>Why it is for information only: ${esc(reasons)}.</p>` : ""}</div>`) : "",
    params.card("The newest passport of each agent", badges.length > 0
      ? badges.map((row) => `<div class="row wrap"><code>${esc(row.agentId)}</code>${row.label ? renderBadgeChip({ status: row.label }) : '<span class="muted">No passport yet</span>'}</div>`).join("")
      : "<div class='muted'>No agents found.</div>"),
    made.length > 0 ? params.card("Passports made on this page or beside a chat", made.map(renderPassportCard).join("")) : ""
  ].join("");
}
