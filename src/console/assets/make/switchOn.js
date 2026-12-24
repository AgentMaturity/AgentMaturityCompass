// The answers on the paper are the only source of the request. No address comes from the browser.
export const reasons = { contract: "A contract with the company", decision: "An official decision", other: "Something else" };
export const listPath = "/api/v1/policy/allowed-ais";
export const changed = "It changed while you were reading. Open it again.";

export function firstAnswers(setup) {
  const { editing, places, choices, stored } = setup;
  const rows = [...choices].sort((a, b) => Number(!!b.project) - Number(!!a.project)).map(choice => {
    const previous = stored?.ais?.find(ai => ai.provider === choice.provider);
    const where = previous?.place ?? "";
    const another = where && ![...places, "US"].includes(where);
    return { ...choice, chosen: editing ? !!previous : !!choice.project, where: another ? "another" : where,
      code: another ? where : "", kind: previous?.basisKind ?? "", reference: "", reviewedBy: "" };
  });
  return { ...setup, rows, step: editing ? "ais" : "start", place: stored?.place ?? stored?.jurisdiction ?? "",
    practice: editing ? stored.practice : true, device: false };
}

export function changeAnswer(s, provider, key, value) {
  return { ...s, rows: s.rows.map(row => row.provider === provider ? { ...row, [key]: value } : row) };
}

export function nextQuestion(s) {
  if (s.step === "start") return s.stage ? "paper" : s.existing ? "open" : "place";
  return s.step === "place" ? "ais" : s.step === "ais" ? "paper" : "save";
}

const country = code => /^[a-z]{2}$/i.test(code) ? code.toUpperCase() : code;
export const locationOf = (row, place) => row.onThisComputer ? place : row.where === "another" ? country(row.code.trim()) : row.where;
export function problem(s) {
  if (s.step === "place" && !s.places.includes(s.place)) return "Choose where this computer stands.";
  if (s.step !== "ais" && s.step !== "paper" || s.stage) return "";
  const selected = s.rows.filter(r => r.chosen);
  if (selected.length > 16) return "Choose up to 16 AIs.";
  for (const row of selected) {
    const where = locationOf(row, s.place);
    if (where === "unknown") return "Then AMC cannot allow it.";
    if (!where) return `Where does ${row.name} answer?${row.where === "another" ? " Enter a place." : ""}`;
    if (where !== s.place && !s.places.includes(where) && !/^[A-Z]{2}$/.test(where) && !s.vocabulary.includes(where))
      return "Use a two-letter country code or a place AMC knows.";
    if (where !== s.place && !(Object.hasOwn(reasons, row.kind) && row.reference.trim() && row.reviewedBy.trim()))
      return `Say what allows ${row.name} to answer there and who checked it.`;
  }
  return "";
}

export function inspectBody(s) {
  const ais = s.rows.filter(row => row.chosen).map(row => {
    const jurisdiction = locationOf(row, s.place);
    return { provider: row.provider, jurisdiction, ...(jurisdiction === s.place ? {} :
      { basis: { kind: row.kind, reference: row.reference.trim(), reviewedBy: row.reviewedBy.trim() } }) };
  });
  return { action: "inspect", jurisdiction: s.place, ...(!s.stage && { ais,
    ...(s.practice && { allowOfflineProbe: true }), ...(s.device && { allowDeviceExample: true }) }) };
}

const sorted = rows => rows.map(row => JSON.stringify([row.provider, row.jurisdiction, row.basisKind])).sort().join("|");
export function matchesPaper(s, review) {
  if (!/^[a-f0-9]{64}$/.test(review?.reviewDigest) || review.jurisdiction !== s.place) return false;
  if (s.stage) return review.action === "stage" && review.registrySha256 === s.stored.registrySha256;
  const sent = inspectBody(s);
  return review.action === "prepare" && review.allowOfflineProbe === !!sent.allowOfflineProbe && review.allowDeviceExample === !!sent.allowDeviceExample
    && Array.isArray(review.ais) && sorted(review.ais) === sorted(sent.ais.map(a => ({ ...a, basisKind: a.basis?.kind ?? null })));
}

export function introduction({ strict, count }) {
  const others = count === 1 ? "one other person says" : count ? `${count === 2 ? "two" : count === 3 ? "three" : count} other people say` : "the reviewers say";
  return strict ? `A strict plan counts for every agent in this workspace. First three short questions, then ${others} yes once more.`
    : `The plan is signed. Switched on, it counts for every agent in this workspace, and only the AIs you allow may be asked. ${others[0].toUpperCase() + others.slice(1)} yes once more.`;
}
