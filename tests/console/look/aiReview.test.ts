import { expect, test } from "vitest";
import { sha256Hex } from "../../../src/utils/hash.js";
import { canonicalize } from "../../../src/utils/json.js";
import { changeAnswer, firstAnswers, inspectBody, problem } from "../../../src/console/assets/make/switchOn.js";
import { switchView } from "../../../src/console/assets/make/switchView.js";
import { view } from "../../../src/console/assets/houseRules/view.js";
import { decisionView } from "../../../src/console/assets/approvals/decision.js";
import { checkedAiPaper } from "../../../src/console/assets/approvals/call.js";
import { listView } from "../../../src/console/assets/approvals/list.js";
import { request } from "../../../src/console/assets/home/facts.js";
import { refused, unavailable } from "../../../src/console/assets/look/parts/aiRules.js";

const me = { username: "Alex", userId: "alex", roles: ["OWNER"], nativeCsrfToken: "test" };
const company = { provider: "anthropic", name: "Anthropic", place: "DE", basisKind: "contract", reference: "<b>Terms", reviewedBy: "Lee" };
const local = { provider: "ollama", name: "Ollama", place: "US", onThisComputer: true, basisKind: null };
const prior = { provider: "openai", name: "OpenAI", place: "US", basisKind: null };
const stored = { state: "ready", place: "US", registrySha256: "a".repeat(64), ais: [company, prior], canChange: true, needsYes: true };
const setup = { editing: true, stored, choices: [company, prior, local], places: ["US"], vocabulary: [] };
const ais = [{ ...company, reviewedBy: "Kim" }, local];
const id = "apprreq_one";
const waiting = { approvalRequestId: id, askedBy: "<b>Jo", ais, yes: 1, needed: 2, added: ["ollama"], removed: ["openai"] };

test("an owner checks the place again and asks for approval when an AI moves", () => {
  const addressChange = "Anthropic has a different address from the one on the list. An owner can renew the list.";
  const list = { ...stored, ais: [{ ...company, addressChange }] };
  const house = String(view({ me, house: {}, allowedAis: list }));
  expect(house).toContain(addressChange);
  expect(house).not.toContain("Anthropic · Germany");
  const told = String(unavailable({ owner: true, providers: [{ id: "anthropic", refused: "rules", addressChange, credential: { configured: true } }] }));
  expect(told).toContain(addressChange);
  expect(told).not.toContain(refused);
  const state = firstAnswers({ ...setup, stored: list, choices: [{ name: "Anthropic", provider: "anthropic", onThisComputer: false }] });
  expect(problem(state)).toBe("Where does Anthropic answer?");
  expect(state.rows[0]).toMatchObject({ chosen: true, where: "", kind: "", reference: "", reviewedBy: "" });
  const samePlace = firstAnswers({ ...setup, stored: list, wanted: [company] });
  const paper = String(switchView({ ...samePlace, step: "paper" }));
  expect(paper).toContain("Changed");
  expect(paper).toContain("I checked this. Ask them");
});

test("every page before a yes names an address that is not the usual one, and after a move the old one too", () => {
  const address = "new.example.org:8443/bonn", addressBefore = "old.example.org";
  const words = "Anthropic at new.example.org:8443/bonn instead of old.example.org", moved = { ...company, address, addressBefore };
  const list = { ...stored, ais: [{ ...company, address: addressBefore, addressChange: "Moved." }, prior] };
  const asked = firstAnswers({ ...setup, stored: list, choices: [{ provider: "anthropic", name: "Anthropic", onThisComputer: false, address, addressBefore }, prior] });
  expect(String(switchView(asked))).toContain(words);
  const answered = Object.entries({ where: "another", code: "DE", kind: "contract", reference: "Terms", reviewedBy: "Lee" })
    .reduce((s, [key, value]) => changeAnswer(s, "anthropic", key, value), { ...asked, step: "paper" });
  expect(problem(answered)).toBe("");
  const own = String(switchView(answered));
  for (const text of ["<strong>Changed</strong> · " + words + " · Germany", "<li>OpenAI · "]) expect(own).toContain(text);
  const house = (allowedAis: object) => String(view({ me, house: {}, allowedAis }));
  expect(house({ ...stored, ais: [{ ...company, address }] })).toContain("Anthropic at " + address + " · Germany");
  const voting = house({ ...stored, ais: [{ ...company, address: addressBefore }, { ...prior, address: "firm.example.org" }],
    waiting: { ...waiting, ais: [moved], status: "QUORUM_MET", yes: 2 } });
  for (const text of [`asked to allow ${words}. 2 of 2 people said yes.`, "<strong>Changed</strong> · " + words, "No longer allowed: OpenAI at firm.example.org"])
    expect(voting).toContain(text);
});

test("unchanged reasons round trip, removal saves now and a wider list has one marked paper", () => {
  const state = firstAnswers(setup);
  expect(problem(state)).toBe("");
  expect(String(switchView(state))).toContain('value="&lt;b&gt;Terms"');
  const entering = firstAnswers({ ...setup, wanted: [{ ...company, place: "US", basisKind: null }] });
  expect(String(switchView({ ...entering, rows: [{ ...entering.rows[0], where: "another" }] }))).toContain("Which one?");
  expect(inspectBody(state).ais[0]).toEqual({ provider: "anthropic", jurisdiction: "DE",
    basis: { kind: "contract", reference: "<b>Terms", reviewedBy: "Lee" } });
  const paper = (wanted: object[], needsYes = true) => String(switchView({ ...firstAnswers({ ...setup,
    stored: { ...stored, needsYes }, wanted }), step: "paper" }));
  expect(paper([company])).toContain("I checked this. Save it");
  expect(paper([company])).not.toContain("Ask them");
  expect(paper(ais, false)).toContain("I checked this. Save it");
  for (const word of ["New", "Changed", "No longer allowed:", "OpenAI", "&lt;b&gt;Terms", "I checked this. Ask them",
    "Other people say yes before this counts. Until then the present list stays."]) expect(paper(ais)).toContain(word);
  expect(paper([ais[0]!])).toContain("Ask them");
});

test("House rules keeps the present list above each request and only owners can use it or ask again", () => {
  const show = (status: string, canChange = true) => String(view({ me, house: {}, allowedAis: { ...stored, canChange,
    waiting: { ...waiting, status, yes: status === "QUORUM_MET" ? 2 : 1, note: status === "DENIED" ? "<b>Wait" : null } } }));
  const pending = show("PENDING");
  expect(pending).toContain("1 of 2 people said yes.");
  expect(pending).toContain("&lt;b&gt;Jo");
  expect(pending.indexOf("OpenAI")).toBeLessThan(pending.indexOf("Read the request"));
  expect(pending).toContain("./approvals?agent=default&amp;approval=" + id);
  expect(pending).not.toContain("Use the new list");
  expect(show("QUORUM_MET")).toContain("Use the new list");
  expect(show("QUORUM_MET")).toContain("Checked by Kim");
  expect(show("QUORUM_MET", false)).not.toContain("Use the new list");
  expect(show("DENIED")).toContain("&lt;b&gt;Wait");
  expect(show("EXPIRED")).toContain("Nobody answered in time.");
  for (const status of ["EXPIRED", "DENIED"]) {
    expect(show(status)).toContain("Ask again");
    expect(show(status, false)).not.toContain("Ask again");
  }
});

test("Home, inbox and approval name the change, and only the signed paper gives decision buttons", async () => {
  const now = Date.now(), valid = { valid: true };
  const title = "Allow Anthropic at ai.example.org/bonn, Ollama for every agent here";
  const paper = { title, ais: [{ ...ais[0], address: "ai.example.org/bonn" }, local], added: ["ollama"], changed: ["anthropic"], removedNames: ["OpenAI"], place: "US" };
  const aiReview = canonicalize({ paper, askedBy: "Jo", initiator: "jo" });
  const digest = sha256Hex(aiReview);
  const q = { id, agentId: "default", toolName: "residency.allowed-ais", summary: title, status: "PENDING", kind: "call",
    createdTs: now, expiresTs: now + 60000, required: 2, received: 0, you: "decide", rolesAllowed: ["OWNER"], decided: [] };
  const record = { request: { ...q, approvalRequestId: id, boundHashes: { intentHash: digest }, initiator: "jo", actionClass: "SECURITY" },
    status: "PENDING", quorum: { required: 2, received: 0 }, requestBindingDigestSha256: "b".repeat(64), decisions: [],
    requestIntegrity: valid, chainIntegrity: valid, contextIntegrity: valid,
    call: { aiReview, title, digest, lines: ["Jo asked."], complete: true, folder: ".", approveHere: true } };
  const state = { me, screen: "call", id, q, now, tab: "you", kill: { active: false, kills: [] },
    waiting: { items: [q], person: me, sources: { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" } } };
  expect(request(q).title).toBe(title);
  expect(String(listView(state))).toContain(title);
  expect(String(listView(state))).not.toContain(q.toolName);
  const show = async (text: string) => {
    const answer = { ...record, call: { ...record.call, aiReview: text } };
    return String(decisionView({ ...state, record: answer, aiPaper: await checkedAiPaper(answer) }));
  };
  const html = await show(aiReview);
  for (const word of [title, "Jo", "New", "<strong>Changed</strong> · Anthropic at ai.example.org/bonn · Germany", "No longer allowed:", "Every other AI is refused, for every agent here.",
    "Checked by Kim", "data-approve", "data-deny"]) expect(html).toContain(word);
  expect(html).not.toContain(q.toolName);
  expect(await show(aiReview.replace("Kim", "Lee"))).not.toMatch(/data-approve|data-deny|data-sign=|data-sim/);
});
