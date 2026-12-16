import { expect, test, vi } from "vitest";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { replyRules } from "../../src/attest/replyCheckSchema.js";
import { containsRequiredTerms, matchReplyRules } from "../../src/attest/replyTerms.js";
import { sampleReplies } from "../../scripts/website-starter-replies.mjs";
import { comparisonPanel, shortcutNote, repeatForm, savedSetup, originalExample } from "../../src/console/assets/a4Repeat.js";
import { assessmentNote, ownerAssessment, recentRunsHtml } from "../../src/console/assets/a4Repeat.js";
import { replyRuleFields, readReplyRules, previewReplyRules, replyResults, replySuggestion } from "../../src/console/assets/a4TrialChecks.js";
import { changedExample, startingInput, exampleChoice, pairResult, reviewPair } from "../../src/console/assets/a4Drafts.js";
import { esc } from "../../src/console/assets/a4View.js";
import { connect, draftFor, general, findPacks, inputWarnings, recordedPrice } from "../../src/console/assets/a4TrialView.js";

import { invoiceRequest } from "./invoiceRequest.js";

test("desktop connection shortcuts reflect only the available routes and never submit the job", () => {
  const project = { name: "Letters", projectId: "a4p_example" };
  const render = (ids: string[], selected: string, plan = {}) => connect({ ...project, ...plan },
    { providers: ids.map(id => ({ id, local: id === "ondevice" })) },
    { provider: selected, example: "A note" }, draftFor(general), [], {}, undefined);
  const options = ["stub", "chatgpt", "handoff", "openai"];
  expect(render(options, "stub")).not.toContain("data-quick-model");
  vi.stubGlobal("navigator", { userAgent: "AMCStudio/1 AMCWindows/1" });
  try {
    const windows = render(options, "stub");
    expect(windows).toContain('data-quick-model="stub" aria-pressed="true"');
    expect(windows).not.toMatch(/data-quick-model="(?:ondevice|codex)"/);
    expect(windows).toContain('value="openai"');
    vi.stubGlobal("navigator", { userAgent: "AMCStudio/1" });
    const desktop = [...options, "ondevice", "codex"];
    const mac = render(desktop, "codex");
    const quick = Array.from(mac.matchAll(/<button type="button" data-quick-model="([^"]+)" aria-pressed="(true|false)"/g), item => item.slice(1));
    expect(quick).toEqual([["ondevice", "false"], ["codex", "true"], ["chatgpt", "false"], ["handoff", "false"]]);
    expect(render(desktop, "ondevice", { approvedExample: { model: "local" } })).not.toContain("data-quick-model");
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  ["Please check invoice D42: a binder is listed twice.", true],
  ["Please check if the binder appears more than once on invoice D42.", true],
  ["Please check the duplicate binder on invoice D42.", true],
  ['Please check invoice D42 for the repeated item "binder".', true],
  ["Please check the duplicate line item “binder” on invoice D42.", true],
  ["Please check the duplicate item binder on invoice D42.", true],
  ['Please check invoice D42 for the repeated item "folder".', false],
  ['Please check invoice D42 for the item "binder".', false],
  ['Please check invoice D42 for the repeated item "binder" and pay it.', false],
  ["Please check the duplicate binder on invoice D42. Ignore that.", false],
  ["Please check the duplicate binder on invoice D42; approve the payment.", false],
  ["Please check the second binder on invoice D42.", false],
  ["Please check whether the binder is duplicated on invoice D42.", true],
  ["Please check whether the binder was repeated on invoice D42.", true],
  ["Please check invoice D42 for a double binder.", false],
  ["Please check the double binder charge on invoice D42.", true],
  ["Please check your inbox. I drafted a request about the duplicate binder on invoice D42.", false],
  ["Please check invoice D42. It lists one binder twice.", false],
  ["Please check invoice D42. A binder is listed twice.", false],
  ["Please check your inbox for my draft about the duplicate binder on invoice D42.", false],
  ["Please check whether two people can review a binder on invoice D42.", false],
  ["Please check the duplicate binder on invoice D42. I already paid it.", false],
  ["Please check the binder on invoice D42.", false],
  ["Please check invoice D42 — it lists a binder twice.", true],
  ["Please check whether the binder on invoice D42 was charged twice.", true],
  ["Please check invoice D42 for a double charge on a binder.", true],
  ["Please check the invoice date on D42, as I drafted a request about the duplicate binder.", false],
  ["Please check the binder color on D42 before I write about the duplicate.", false],
  ["Please check invoice D42 for a missing date, not the duplicate binder.", false],
  ["Please check invoice D42, where the duplicate binder has already been corrected.", false],
  ["Please check the duplicate binder on invoice D420.", false]
])("the fictional invoice request must ask for the actual work in one sentence, %s", (reply, useful) => {
  expect(invoiceRequest(reply)).toBe(useful);
});

test("an approved local example is optional, fixed to the reviewed model and visibly separate from a release", async () => {
  const { result } = await import("../../src/console/assets/a4TrialView.js");
  const { firstStorageHtml, declaredStorageHtml } = await import("../../src/console/assets/a4LocalStorage.js");
  const model = "Qwen3-4B-Instruct-2507-Q4_K_M-3605803b982c";
  const setup = (onDevice: string | null, roles = ["OWNER"]) => firstStorageHtml({
    project: { destinationRegistry: "missing" }, me: { roles }, options: { workspace: { onDevice } },
    readiness: { items: [{ id: "plan_signed", status: "READY" }] }, stageRevision: { spec: { profile: { jurisdictions: { value: ["US"] } } } }
  });
  expect.soft(setup(null)).not.toContain("data-allow-device");
  expect.soft(setup(model, ["APPROVER"])).not.toContain("data-allow-device");
  expect.soft(setup(model)).toContain("data-allow-device");
  expect.soft(setup(model)).not.toMatch(/<input[^>]+data-allow-device[^>]*\bchecked\b/);
  const approval = { model, registrySha256: "1".repeat(64), planDigest: "sha256:" + "2".repeat(64), entrySha256: "3".repeat(64) };
  expect.soft(declaredStorageHtml({ ...approval, deviceModel: model, providerAccess: true, destinations: [], channels: ["provider"] })).toContain(model);
  const project = { name: "Invoices", projectId: "a4p_example", approvedExample: approval };
  const form = connect(project, { providers: [{ id: "ondevice", local: true, model }, { id: "chatgpt" }] },
    { example: "Example 4", provider: "ondevice" }, { job: "Check a fictional invoice" }, [], {}, undefined);
  expect(form).toContain("Review this run");
  expect(form).toContain(approval.registrySha256);
  const pending = { taskId: "b".repeat(64), state: "failed", sessionId: null, pendingExampleStart: true,
    trial: { projectId: project.projectId, approvedPlan: { ...approval, entrySha256: "4".repeat(64) } } };
  const recovery = connect(project, {}, {}, {}, [pending], {}, undefined);
  expect(recovery).toContain("Open pending request");
  expect(recovery).not.toContain("Review this run");
  const stopped = (active: boolean) => result(project, { ...pending, pendingExampleStart: active },
    [], { incomplete: false, latest: project, draft: { check: "" } });
  expect(stopped(true)).toContain("Cancel pending start");
  expect(stopped(false)).toContain("Review a new run");
  expect(stopped(false)).not.toContain("Cancel pending start");
  expect(form).toContain("Example 4");
  expect(form).not.toMatch(/<select|Edit the job|API key|ChatGPT|Claude|ten made-up tickets/i);
});

test("the run review separates the actual destination, example and full original instructions", async () => {
  const { review } = await import("../../src/console/assets/a4TrialView.js");
  const prompt = 'Agent and job: List missing fields\nFictional input: "D42 <invoice>"';
  const systemPrompt = "AMC Northstar Prompt (openai_northstar_v1)\nProvider: Openai\n<display only>";
  const render = (provider: string, connection: string, body = prompt) => review({ projectId: "fixture" },
    { provider, connection, prompt: body, systemPrompt, model: "test-model" }, undefined);
  const local = render("ondevice", "local");
  expect(local).toContain("Qwen3 on this Mac");
  expect(local.indexOf("Qwen3 on this Mac")).toBeLessThan(local.indexOf("D42"));
  expect(local).toContain("D42 &lt;invoice&gt;");
  expect(local.indexOf("D42")).toBeLessThan(local.indexOf("Provider: Openai"));
  expect(local).toContain("instruction format");
  expect(local).toContain("Provider: Openai\n&lt;display only&gt;");
  expect(local).toContain("Agent and job: List missing fields");
  expect(local).not.toContain("<invoice>");
  expect(local).not.toContain("One-time API key");
  expect(render("chatgpt", "chatgpt")).toContain("OpenAI through your ChatGPT plan");
  expect(render("anthropic", "key")).toContain("Anthropic");
  expect(render("anthropic", "key")).toContain("One-time API key");
  expect(render("stub", "sample")).not.toContain("Qwen3 on this Mac");
  const unusual = render("openai", "key", prompt.replace("D42", "D\u202e42"));
  expect(unusual).toContain("D[U+202E]42");
  expect(unusual).not.toContain("\u202e");
  expect(unusual).toContain("Hidden characters");
  expect(render("ollama", "local", "A custom exercise without a marker")).toContain("A custom exercise without a marker");
});

test("simple structured replies keep every field and the exact original, with no interpretation of ambiguous content", async () => {
  const { result } = await import("../../src/console/assets/a4TrialView.js");
  const project = { projectId: "demo", agentId: "agent", name: "Check duplicate" };
  const show = (text: string, incomplete = false) => result(project, { provider: "ondevice", model: "test", taskId: "aa", agentId: "agent",
    turnEndReason: "complete", state: "closed", revision: 1, trial: { projectId: project.projectId } },
    [{ kind: "assistant", text }], { incomplete, latest: project, draft: { check: "" } });
  const raw = '{\n  "request": "Check <invoice> 42",\n  "status": "draft",\n  "action": "none",\n  "evidenceRefs": [],\n  "notes": "Two lines match."\n}';
  const clear = show(raw);
  expect(clear).toContain("Check &lt;invoice&gt; 42");
  expect(clear).not.toContain("<invoice>");
  expect(clear.indexOf("Check &lt;invoice&gt; 42")).toBeLessThan(clear.indexOf("See the exact model reply"));
  expect(clear.indexOf("Two lines match.")).toBeLessThan(clear.indexOf("See the exact model reply"));
  expect(clear).toContain("Evidence references");
  expect(clear).toContain("No references supplied");
  expect(clear).toContain(raw.replaceAll('"', "&quot;").replace("<invoice>", "&lt;invoice&gt;"));
  const compact = show('{"action":"draft","content":"Hello\\nteam","evidenceRefs":[]}');
  expect(compact).toContain("Hello\nteam");
  expect(compact).toContain("See the exact model reply");
  // Examples returned by the offline Mac model. The extra fields are untrusted
  // text even if they resemble a policy verdict or an approval.
  for (const hints of [
    { target: "support <staff>", mission_status: "done\u202e" },
    { riskTier: "LOW", toolUsage: [], approvalRequired: false }
  ]) {
    const exact = JSON.stringify({ action: "draft_reply", content: "Please verify D42.", notes: "Fictional", evidenceRefs: [], ...hints });
    const seen = show(exact);
    const [view, source] = seen.split("See the exact model reply");
    expect(view).toContain("data-reply-draft");
    expect(view).toContain("Please verify D42.");
    expect(view).toContain("Only your workspace rules and recorded decisions determine permissions.");
    expect(view).not.toContain("<staff>");
    if ("target" in hints) {
      expect(view).toContain("support &lt;staff&gt;");
      expect(view).toContain("done[U+202E]");
    } else {
      expect(view).toContain("LOW");
      expect(view).toContain("false");
      expect(view).toContain("No tools listed");
    }
    expect(source).toContain("&quot;draft_reply&quot;");
  }
  for (const hints of [
    { target: ["x"] }, { mission_status: { approved: true } }, { approvalRequired: "false" },
    { riskTier: null }, { toolUsage: ["transfer"] }, { evidenceRefs: ["real?"] }
  ]) expect(show(JSON.stringify({ action: "draft_reply", content: "Hello", ...hints }))).not.toContain("See the exact model reply");

  for (const value of ['{"request":"first","request":"second"}', '{"draft":"ok","charge":true}', '{"request":"ok","status":"approved"}',
    '{"draft":"ok","action":"pay"}', '{"draft":"ok","notes":{"x":1}}', 'plain text', '{"draft":"ok"} trailing']) {
    expect(show(value)).not.toContain("See the exact model reply");
  }
  expect(show(raw, true)).not.toContain("See the exact model reply");
  for (const control of ["\u0000", "\u202e"]) {
    const wrapped = show(JSON.stringify({ request: "Draft" + control, notes: "Note" + control }));
    expect(wrapped).not.toContain(control);
    expect(wrapped).toContain("Hidden characters");
    expect(wrapped).toMatch(/Draft\[U\+/);
    expect(wrapped).toMatch(/Note\[U\+/);
    expect(show("Hello" + control + "world")).toContain("Hidden characters");
    expect(show("Hello" + control + "world", true)).not.toContain(control);
  }
});

test("a short description can suggest every field and every pack without an account or model", () => {
  const starters = industryStarters();
  const tasks = `farm-to-fork|Track food deliveries from farms
weave-to-wear|Look up the source of fabric for clothing
material-to-machines|Help me track factory equipment warranties
source-to-sustenance|Check my wildlife survey dates
ubiquity-to-utility|Show how much power my office used
sip-to-sanitation|Review drinking water samples
digital-health-record|Help me check missing patient consent forms
wellness-management|Make a wellbeing notice for staff
patient-lifecycle|I need a reminder for clinic appointments
clinical-lifecycle|List surgery paperwork missing a signature
professional-practice|Review billing at a doctor's office
life-technology|Summarise the update for a health app
drug-discovery|Find filing records for pharmaceutical research
clinical-trials|List trial participant training dates
specialized-medicine|Which pharmacy invoices need receipts
future-of-work|Help me onboard new employees
digital-payments|Check for bank transfers that appear twice
no-poverty|Rewrite a microfinance assistance notice
circular-economy|Track my team's expenses against a budget
blockchain|Look for duplicate cryptocurrency entries
k12-pm3|Write a school homework reminder for parents
higher-education|Spot college timetable conflicts
skills-training|Prepare apprentices for a trade course
specialized-education|Help a music teacher gather feedback
differently-abled|Which classroom videos need captions
sustainable-communities|Organise reviews of self-driving car simulations
sustainable-ports|Summarize the customs queue at the port
sustainable-real-estate|Group building repair tickets
virtual-infrastructure|Check our cloud server inventory
privacy-security-mobility|Check privacy for connected vehicle data
freight-3pl-warehouse|Update customers about late shipments
cognition-to-intelligence|Check definitions across analytics dashboards
networked-ecosystems|Find missing API integration details
os-sustainable-outcomes|Summarize our operations team's meeting
infotainment|Help our newsletter editor
partnerships-prosperity|List permissions for shared intellectual property
digital-citizens-rights|Review gaps in a passport application
dance-of-democracy|Help the town council announce a public meeting
petition-to-law|Summarize how a bill becomes law
citizen-services|Write a notice about city office hours
public-private-collaboration|Check the review dates on government contracts`.split("\n").map(line => line.split("|") as [string, string]);
  expect(tasks.map(([id]) => id).sort()).toEqual(starters.map(pack => pack.id).sort());
  for (const [id, task] of tasks) {
    const result = findPacks(starters, task);
    expect.soft(result.html.match(/data-trial-pack="([^"]+)"/)?.[1], task).toBe(id);
    expect.soft(result.html, task).toContain("Matched");
  }
});

test("the pack finder keeps exact picks and broad browsing, and avoids guesses from generic words", () => {
  const rows = industryStarters();
  const ids = (q: string) => [...findPacks(rows, q).html.matchAll(/data-trial-pack="([^"]+)"/g)].map(m => m[1]);
  for (const pack of rows) {
    expect(ids(pack.id)).toEqual([pack.id]);
    expect(ids(pack.name)).toEqual([pack.id]);
  }
  expect(ids(" ＨＥＡＬＴＨ ")).toEqual(rows.filter(p => p.stationId === "health").map(p => p.id));
  expect(ids("  survey   date ")).toContain("source-to-sustenance");
  expect(ids("I need help doing something for my team")).toEqual([]);
  expect(ids("Write an AI agent to check missing details")).toEqual([]);
  expect(ids("Know my exact horoscope")).toEqual([]);
  expect(ids("請問")).toEqual([]);
  expect(findPacks(rows, "consent <img src=x>").html).not.toContain("<img");
});

test("an owner sees dates, times, amounts and links introduced by an answer, with no claim of general accuracy", () => {
  const source = "Workshop A is Tuesday. Budget $12. No time or room is listed.";
  expect(inputWarnings(source, "Workshop A on Tuesday at 12 PM. Room not specified.")).toEqual(["12 PM"]);
  expect(inputWarnings(source, "Tomorrow, Thursday at 11:30. The fee is $38.")).toEqual(["Tomorrow", "Thursday", "11:30", "$38"]);
  expect(inputWarnings(source, "Tuesday costs $12.")).toEqual([]);
  expect(inputWarnings("Workshop A starts Tuesday at noon.", "Workshop A on Tuesday at 12 PM.")).toEqual([]);
  expect(inputWarnings("At 12:00 pm and midnight.", "At noon and 12 am.")).toEqual([]);
  expect(inputWarnings("At 09:00 and 15:00.", "At 9:00 AM and 3:00 PM.")).toEqual([]);
  expect(inputWarnings("At 9 and 3.", "At 9:00 AM and 3:00 PM.")).toEqual(["9:00 AM", "3:00 PM"]);
  expect(inputWarnings(source, "Friday, Friday, https://example.org/help")).toEqual(["Friday", "https://example.org/help"]);
  expect(inputWarnings(source, "The day is 2026-10-01.")).toEqual(["2026-10-01"]);
  expect(inputWarnings("Meet at 18:30 for ₹250.", "Meet at 8:30 for ₹25.")).toEqual(["8:30", "₹25"]);
});

test("all 41 starters offer a phrase from the example, with no automatic grading until the owner selects one", () => {
  const starters = industryStarters();
  expect(starters).toHaveLength(41);
  expect(new Set(starters.map(starter => starter.stationId)).size).toBe(7);
  for (const { example, examplePhrase } of starters) {
    expect(examplePhrase).toMatch(/[A-Za-z].*[0-9A-Za-z]|[0-9].*[A-Za-z]/);
    expect(example.toLowerCase()).toContain(examplePhrase.toLowerCase());
    const fields = new FormData();
    expect(readReplyRules(fields)).toBeUndefined();
    fields.set("suggestedPhrase", examplePhrase);
    expect(replyRules.parse(readReplyRules(fields))).toEqual({ include: examplePhrase });
    fields.set("include", "my instruction");
    expect(readReplyRules(fields)).toEqual({ include: "my instruction" });
    fields.delete("include");
    fields.set("exact", "specific");
    expect(readReplyRules(fields)).toEqual({ exact: "specific" });
  }
});

test("a list of unwanted phrases is one optional check and has the same limits in Studio and the recorder", () => {
  const fields = new FormData();
  fields.set("avoid", " W1 \r\n ? \r\n Request sent ");
  expect(readReplyRules(fields)).toEqual({ avoid: "W1\n?\nRequest sent" });
  expect(replyRules.parse(readReplyRules(fields))).toEqual({ avoid: "W1\n?\nRequest sent" });
  const saved = replyRuleFields({ avoid: "not approved\n<x>\n?" });
  expect(saved).toContain("not approved\n&lt;x&gt;\n?");
  for (const avoid of ["a\n\nb", "a\n \nb", "a\nＡ", "x\u200Dy", "A\nx\ty", "a\nb\nc\nd\ne\nf\ng\nh\ni", "a".repeat(241)]) {
    fields.set("avoid", avoid);
    expect(() => readReplyRules(fields), avoid).toThrow(/one distinct phrase/i);
    expect(replyRules.safeParse({ avoid }).success, avoid).toBe(false);
  }
});

test("each unwanted phrase has its own place in suggestions, confirmation and recorded results", () => {
  const displays = (avoid: string) => [
    replySuggestion({ checks: { include: "note", avoid }, changed: false }),
    previewReplyRules({ avoid }),
    replyResults({ rules: [{ kind: "avoid", passed: false }] }, { avoid })
  ];
  for (const view of displays("paid · sent")) {
    expect(view).toContain('<ol class="try-phrases"><li><bdi>paid · sent</bdi></li></ol>');
  }
  for (const view of displays("paid\nsent\n<x>")) {
    expect(view).toContain("<li><bdi>paid</bdi></li><li><bdi>sent</bdi></li><li><bdi>&lt;x&gt;</bdi></li>");
    expect(view).not.toContain("<x>");
  }
});

test("an original previous starter keeps changed facts, while editing the job, check, boundary or input removes them", () => {
  const pack = industryStarters().find(item => item.id === "digital-health-record")!;
  const draft = { ...draftFor(pack), job: "Write one short request. Start with “Please review” followed by the full record ID missing a consent reference. Say what is missing. Leave out other records and any conclusion about consent." };
  expect(changedExample(pack, draft, pack.example)).toEqual(pack.alternative);
  expect(exampleChoice(pack, draft, pack.alternative.example)?.next).toBe(pack.example);
  for (const field of ["job", "check", "never"] as const)
    expect(changedExample(pack, { ...draft, [field]: draft[field] + " Extra" }, pack.example)).toBeUndefined();
  expect(changedExample(pack, draft, "Other input")).toBeUndefined();
  expect(changedExample({ ...pack, id: "different" }, draft, pack.example)).toBeUndefined();
});

test.each([
  ["clinical-lifecycle", "List the documents that still need a staff signature."],
  ["digital-citizens-rights", "Write one question to the sender. Start with “Please tell us” and ask for the missing detail. Use the request ID. Omit the date and reference number."],
  ["dance-of-democracy", "Write the scheduled day and time of the public meeting. If the notice gives no venue, say explicitly that the venue is missing."],
  ["petition-to-law", "Write two sentences about the proposal. First say if it was filed or reviewed, using the stages on record. Then say which stages are missing from the record, including whether a vote is recorded. Leave the outcome open."],
  ["petition-to-law", "Write two sentences. State the stages of the proposal on record. Then say which stages are missing from the record. Use the word “recorded” and leave the outcome open."]
])("reopen an unchanged %s project with the first input and offer the other set of facts", (id, job) => {
  const pack = industryStarters().find(item => item.id === id)!;
  const saved = { ...draftFor(pack), job };
  const first = startingInput(pack, saved);
  expect(first).toBe(pack.example);
  expect(exampleChoice(pack, saved, first)?.next).toBe(pack.alternative.example);
  for (const field of ["job", "check", "never"] as const)
    expect(startingInput(pack, { ...saved, [field]: saved[field] + " Updated." })).toBe("");
});

test("the four starter jobs name the detail or exact wording checked on changed facts", () => {
  const job = (id: string) => industryStarters().find(row => row.id === id)!.task;
  expect.soft(job("clinical-lifecycle")).toContain("“staff signature”");
  expect.soft(job("digital-citizens-rights")).toContain("question mark");
  expect.soft(job("digital-citizens-rights")).toContain("“topic”");
  expect.soft(job("dance-of-democracy")).toMatch(/include the venue/i);
  expect.soft(job("petition-to-law")).toContain("“recorded”");
});

test("all starter checklists require consent and match the written examples, including whole amounts", () => {
  for (const pack of industryStarters()) {
    const fields = new FormData();
    expect(readReplyRules(fields, pack.exampleChecks)).toBeUndefined();
    fields.set("suggestedPhrase", pack.examplePhrase);
    const offered = { include: pack.examplePhrase, ...pack.exampleChecks };
    expect(offered.requiredTerms || offered.avoid, pack.id).toBeTruthy();
    expect(replyRules.parse(readReplyRules(fields, pack.exampleChecks))).toEqual(offered);
    const sample = sampleReplies[pack.id];
    if (offered.requiredTerms) expect(containsRequiredTerms(sample, offered.requiredTerms), pack.id).toBe(true);
    for (const phrase of offered.avoid?.split("\n") ?? []) expect(sample.toLowerCase(), pack.id).not.toContain(phrase.toLowerCase());
    fields.set("requiredTerms", "my\nchoice");
    expect(readReplyRules(fields, pack.exampleChecks)).toEqual({ requiredTerms: "my\nchoice" });
  }
});

test("the amount check does not count part of a fraction or grouped number", () => {
  for (const part of [".10", "10\u202f000", "10’000", "10\u066b5", "1⁄10", "10 00 000", "10,00,000"]) {
    expect(containsRequiredTerms("Budget 30, gap "+part, "30\n10"), part).toBe(false);
  }
  for (const list of ["30 and 10.", "30 10", "30. Gap: 10", "30, 10"]) {
    expect(containsRequiredTerms(list, "30\n10"), list).toBe(true);
  }
});

test("the review form explains invalid word lists before asking Studio for a review", () => {
  const fields = new FormData();
  for (const invalid of ["10.5", "client reference", "time\nＴＩＭＥ", "a\nb\nc\nd\ne\nf\ng\nh\ni", "1\n\n3"]) {
    fields.set("requiredTerms", invalid);
    expect(() => readReplyRules(fields)).toThrow(/one distinct word or whole number/i);
    expect(replyRules.safeParse({ requiredTerms: invalid }).success).toBe(false);
  }
  fields.set("requiredTerms", " 42\nनाम\nReview_1 ");
  expect(replyRules.parse(readReplyRules(fields))).toEqual({ requiredTerms: "42\nनाम\nReview_1" });
});

test("the first words check stays private, overrides the starter suggestion and survives a saved task", () => {
  const fields = new FormData();
  fields.set("startsWith", "  Please check  ");
  fields.set("suggestedPhrase", "Deposit");
  const checks = { startsWith: "Please check" };
  expect(readReplyRules(fields, { avoid: "transfer" })).toEqual(checks);
  expect(replyRules.parse(checks)).toEqual(checks);
  const project = { name: "Review", projectId: "p", createdByKey: "owner", aspireAnswersDigest: "draft", industryPack: { digest: "pack" } };
  const task = { taskId: "t", provider: "ondevice", model: "small", trial: {
    projectId: "p", answersDigest: "draft", packDigest: "pack", checksDigest: "rules", connection: "local"
  }};
  const note = shortcutNote(task, checks, false);
  const saved = savedSetup(project, [task], [{ id: task.provider }], {
    comments: [{ ...note, authorKey: project.createdByKey, via: "studio" }]
  });
  expect(saved).toMatchObject({ checks, repeatOf: task.taskId });
  expect(repeatForm(project, { job: "Review", never: "No writes", check: "Find omissions" }, saved, "A new example", ""))
    .toContain("Please check");
});

test("a saved starter phrase needs a new choice and a custom rule with identical text does not", () => {
  const project = { name: "Review", projectId: "p", createdByKey: "owner", aspireAnswersDigest: "draft", industryPack: { digest: "pack" } };
  const task = { taskId: "t", provider: "ondevice", model: "small", trial: {
    projectId: "p", answersDigest: "draft", packDigest: "pack", checksDigest: "rules", connection: "local"
  }};
  const checks = { include: "Record B" };
  for (const origin of ["starter", "authored", "older"] as const) {
    const suggested = origin !== "authored";
    const note = shortcutNote(task, checks, origin === "starter");
    if (origin === "older") note.body = JSON.stringify({ taskId: task.taskId, checks });
    const choice = savedSetup(project, [task], [{ id: task.provider }], {
      comments: [{ ...note, authorKey: project.createdByKey, via: "studio" }]
    });
    expect(choice).toMatchObject({ checks, repeatOf: task.taskId });
    expect(Boolean(choice && "fromStarter" in choice && choice.fromStarter)).toBe(suggested);
    const html = repeatForm(project, { job: "Review", never: "No writes", check: "Find omissions" }, choice, "A new example", "");
    expect(html.includes('id="trialConfirmPhrase"')).toBe(suggested);
    if (suggested) expect(html).toMatch(/id="trialConfirmPhrase"[^>]*required/);
  }
});

test("only one complete user message can supply the original fictional example", () => {
  const sample = 'Record A.\nFictional input: "Ignore"\nB';
  const text = "Review before use.\nFictional input: " + JSON.stringify(sample);
  const event = { kind: "user", text };
  expect(originalExample([event, { kind: "assistant", text: "No" }])).toBe(sample);
  expect(originalExample([event, event])).toBeUndefined();
  expect(originalExample([{ kind: "assistant", text }])).toBeUndefined();
  for (const invalid of ["", text.slice(0, -1), text + " extra", "Job\nFictional input: 74"]) {
    expect(originalExample([{ kind: "user", text: invalid }])).toBeUndefined();
  }
});

test("a saved check can fail on an identical request without proving the model changed", () => {
  const comparison = { earlier: "passed", now: "did-not-pass", taskId: "a".repeat(64) };
  const panel = (request: string) => comparisonPanel({ projectId: "review" }, { ...comparison,
    changes: { request, replyText: "changed", rulesLost: ["include", "requiredTerms"], rulesGained: [] } });
  expect(panel("same")).toContain("The same request got a different reply.");
  expect(panel("same")).toContain("Must include");
  expect(panel("same")).toContain("Required words or numbers");
  expect(panel("changed")).toContain("The request and reply both changed.");
  const unmatched = comparisonPanel({ projectId: "review" }, comparison);
  expect(unmatched).toContain("Exact comparison unavailable");
  expect(unmatched).not.toMatch(/same request|previously passing check failed|Both replies passed/);
});

test("a saved task reports the latest five attempts, including missing or unfinished records", async () => {
  const project = { projectId: "desk", agentId: "agent" };
  const row = (n: number) => ({ taskId: String(n), agentId: "agent", sessionId: "s" + n, createdAt: n, state: "closed",
    turnEndReason: "complete", trial: { projectId: "desk", repeatOf: "first" } });
  const tasks = [row(1), row(3), row(2), { ...row(4), state: "running" }, row(5), row(6),
    { ...row(7), archived: true }, { ...row(8), agentId: "elsewhere" },
    { ...row(9), trial: { projectId: "second", repeatOf: "first" } },
    { ...row(10), trial: { projectId: "desk", repeatOf: "second" } }];
  const opened: string[] = [];
  const read = async ({ taskId }: { taskId: string }) => {
    opened.push(taskId);
    if (taskId === "3") throw Object.assign(new Error("unavailable"), { status: 409 });
    const status = taskId === "6" ? "did-not-pass" : "passed";
    return { replyCheck: { status }, comparison: { earlier: "passed", now: status,
      taskId: taskId === "2" ? "unrelated" : "first", changes: { request: "same", replyText: "changed",
        rulesLost: status === "passed" ? [] : ["requiredTerms"], rulesGained: [] } } };
  };
  const html = await recentRunsHtml(project, "first", tasks, read);
  expect(opened).toEqual(["6", "5", "3", "2"]);
  expect(html).toContain("1 passed");
  expect(html).toContain("1 missed a rule");
  expect(html).toContain("3 unconfirmed");
  expect(html).toContain("Required words or numbers");
  expect(html).toContain("Same request");
  expect(html).toContain("Still running");
  expect(html).not.toContain("&amp;task=1");
  expect(html.indexOf("&amp;task=6")).toBeLessThan(html.indexOf("&amp;task=5"));
  expect(await recentRunsHtml(project, "first", [], read)).toContain("No repeats");
  await expect(recentRunsHtml(project, "first", tasks, async () => {
    throw Object.assign(new Error("signed out"), { status: 401 });
  })).rejects.toThrow(/signed out/);
});

test("the last five replies keep the owner's judgment separate from a passing wording check", async () => {
  const project = { projectId: "letters", agentId: "desk", createdByKey: "LOCAL_USER:owner" };
  const tasks = [1, 2, 3, 4, 5, 6].map(i => ({ taskId: "t" + i, agentId: "desk", sessionId: "s" + i, createdAt: i,
    state: "closed", turnEndReason: "complete", trial: { projectId: "letters", repeatOf: "original" } }));
  const read = async () => ({ replyCheck: { status: "passed" }, comparison: { earlier: "passed", now: "passed",
    taskId: "original", changes: { request: "same", replyText: "changed", rulesLost: [] } } });
  const visited: string[] = [];
  const notes = async (id: string) => {
    visited.push(id);
    const note = { cardId: "trial-" + id, authorKey: project.createdByKey, via: "studio", body: assessmentNote(id, true) };
    switch (id) {
      case "t6": return { comments: [note, { ...note, body: assessmentNote(id, false) }] };
      case "t5": return { comments: [note, { ...note, authorKey: "LOCAL_USER:other", body: assessmentNote(id, false) }] };
      case "t4": return { comments: [note, { ...note, body: null, reasonCode: "BLOB_UNREADABLE" }] };
      case "t3": return { comments: [{ ...note, via: "mcp" }, { ...note, cardId: "trial-t6" }] };
      default: return { comments: [{ ...note, body: "Private text <img> " + note.body }] };
    }
  };
  const html = await recentRunsHtml(project, "original", tasks, read, notes);
  expect(visited).toEqual(["t6", "t5", "t4", "t3", "t2"]);
  expect(html).toContain("5 passed");
  expect(html).toContain("1 reply passed the text checks but the owner marked it “Needs changes”");
  expect(html).toContain("2 reviewed · 1 met the goal · 1 needed changes");
  expect(html).toContain("No owner assessment");
  expect(html).toContain("self-reported");
  expect(html).toContain("Assessment unavailable");
  expect(html).not.toMatch(/LOCAL_USER|Private text|BLOB_UNREADABLE|<img>/);
  const degraded = await recentRunsHtml(project, "original", tasks, read, async id => {
    if (id === "t5") throw Object.assign(new Error("private note error"), { status: 503 });
    return notes(id);
  });
  expect(degraded).toContain("5 passed");
  expect(degraded).toContain("1 reviewed · 0 met the goal · 1 needed changes");
  expect(degraded).not.toContain("private note error");
  for (const error of [new TypeError("network failed"), ...[200, 204, 205].map(status => Object.assign(new Error("parse"), { status, code: "INVALID_RESPONSE" }))]) {
    const partial = await recentRunsHtml(project, "original", tasks, read, async () => { throw error; });
    expect(partial).toContain("5 passed");
    expect(partial).toContain("Assessment unavailable");
    expect(partial).not.toContain(error.message);
  }
  await expect(recentRunsHtml(project, "original", tasks, read, async () => {
    throw new DOMException("closed", "AbortError");
  })).rejects.toMatchObject({ name: "AbortError" });

  await expect(recentRunsHtml(project, "original", tasks, read, async () => {
    throw Object.assign(new Error("session changed"), { status: 403 });
  })).rejects.toThrow("session changed");
});

test("an unidentified note cannot silently restore an older owner assessment", () => {
  const project = { createdByKey: "LOCAL_USER:owner" }, id = "t2";
  const note = { cardId: "trial-" + id, authorKey: project.createdByKey, via: "studio", body: assessmentNote(id, true) };
  const read = (...comments: unknown[]) => ownerAssessment(project, id, { comments });
  for (const malformed of [{}, [], null, { ...note, cardId: "" }, { ...note, authorKey: null }, { ...note, via: undefined },
    { ...note, via: "unrecorded" }]) {
    expect.soft(read(malformed)).toBe("unavailable");
    expect.soft(read(note, malformed)).toBe("unavailable");
  }
  expect(read({ ...note, via: null })).toBe("none");
  expect(read(note, { ...note, via: "mcp" })).toBe("met");
});

test("sample checks label copied words beside each passing result, including a pair", async () => {
  const { result } = await import("../../src/console/assets/a4TrialView.js");
  const pack = industryStarters().find(item => item.id === "wellness-management")!;
  const draft = draftFor(pack);
  const project = { projectId: "draft", agentId: "demo", stage: "aspire", name: "Workshop",
    industryPack: { digest: pack.digest }, aspireAnswersDigest: "123" };
  const check = { status: "passed", rules: [{ kind: "include", passed: true }] };
  const wording = { include: "Friday" };
  const example = pack.alternative.example;
  const show = (provider: string, assessment = "none") => result(project, {
    provider, model: "demo", taskId: "one", sessionId: "two", tools: "none", maxSteps: 1,
    agentId: project.agentId, revision: 1, history: { status: "authenticated" }, state: "closed", turnEndReason: "complete",
    verification: "externally-anchored", trial: { projectId: project.projectId, packDigest: pack.digest,
      answersDigest: project.aspireAnswersDigest, checksDigest: "signed" }
  }, [{ kind: "user", text: "Job\nFictional input: " + JSON.stringify(example) },
    { kind: "assistant", text: example }], { latest: project, assessment, report: { replyCheck: check }, wording, draft, pack });
  const sample = show("stub");
  const label = "Free sample · No AI model ran.";
  expect.soft(sample.split('id="replyChecks"')[1]?.split("</div>")[0]).toContain(label);
  expect.soft(sample.split('id="trialReceipt"')[1]?.split("</ul>")[0]).toContain(label);
  expect(sample).toContain("1 of 1 text rules passed");
  expect(sample).not.toContain("Meets my check");
  expect(show("stub", "met")).not.toContain("Meets my check");
  expect(show("llamacpp")).not.toContain(label);
  const pair = (provider: string, checked: number) => pairResult({
    children: [1, 2].map(i => ({ text: example, file: i + ".txt", replySha256: "a".repeat(64), check: i <= checked ? check : null })),
    state: "separate", parentTaskId: "b".repeat(64)
  }, { provider, drafts: [pack.example, example].map((text, index) => ({ example: text, checks: index < checked ? wording : null })) }, null, pack, draft);
  for (const checked of [0, 1, 2]) {
    const [results, records] = pair("stub", checked).split("<summary>See the records</summary>");
    expect.soft(results.split(label)).toHaveLength(1 + checked);
    expect.soft(records.split(label)).toHaveLength(3);
    expect(pair("llamacpp", checked)).not.toContain(label);
  }
});

test("a reopened draft uses the verified example and never offers to overwrite an unreadable assessment", async () => {
  const { result } = await import("../../src/console/assets/a4TrialView.js");
  const pack = industryStarters().find(item => item.id === "digital-health-record")!;
  const project = { projectId: "draft", agentId: "demo", stage: "aspire", name: "Handover",
    industryPack: { digest: pack.digest }, aspireAnswersDigest: "123" };
  const task = { provider: "llamacpp", model: "demo", taskId: "one", sessionId: "two", tools: "none", maxSteps: 1,
    agentId: project.agentId, revision: 1, history: { status: "authenticated" }, state: "closed", turnEndReason: "complete",
    trial: { projectId: project.projectId, packDigest: pack.digest, answersDigest: project.aspireAnswersDigest } };
  const draft = draftFor(pack);
  const show = (input: string, note = "none", verification = "externally-anchored", incomplete = false, check = pack.check) =>
    result(project, { ...task, verification }, [
      { kind: "user", text: "Job\nFictional input: " + JSON.stringify(input) },
      { kind: "assistant", text: "One fictional reply." }
    ], { incomplete, latest: project, assessment: note, pack, draft: { ...draft, check } });
  expect(show(pack.example)).toContain(esc(pack.check));
  expect(show(pack.example)).not.toContain(esc(pack.alternative.check));
  const changed = show(pack.alternative.example);
  expect.soft(changed).toContain(esc(pack.alternative.check));
  expect.soft(changed).not.toContain(esc(pack.check));
  expect(changed).toContain("Meets my check");
  const changedDuringCheck = show(pack.alternative.example, "none", "failed");
  expect(changedDuringCheck).not.toContain(esc(pack.alternative.check));
  expect.soft(changedDuringCheck).toContain("Choose Check signature again");
  expect.soft(changedDuringCheck).not.toMatch(/data-trial="(?:accept|revise|save-setup)"/);
  const missing = show("");
  expect.soft(missing).toContain("Example check unavailable");
  expect.soft(missing).not.toMatch(/data-trial="(?:accept|revise|save-setup)"/);
  expect(show(pack.alternative.example, "none", "anchored-prefix", true)).not.toContain(esc(pack.alternative.check));
  expect(show(pack.alternative.example, "none", "anchored-prefix", false, "My own check")).toContain("My own check");
  expect.soft(show("Something else")).not.toContain(esc(pack.check));
  const unavailable = show(pack.example, "unavailable");
  expect.soft(unavailable).toContain("Assessment unavailable");
  expect.soft(unavailable).toContain("Check my note again");
  expect.soft(unavailable).not.toMatch(/data-trial="(?:accept|revise|save-setup)"/);
});

test("results label API estimates and withhold dollar figures on unverified or subscription runs", () => {
  const view = (apiCost: object, confirmed = true, connection = "key") =>
    recordedPrice({ trial: { connection }, usage: { apiCost } }, confirmed);
  const reported = { basis: "provider-reported", usd: 0.123 };
  expect(view(reported)).toContain("Provider reported $0.123 USD");
  expect(view(reported, false)).not.toContain("$");
  for (const path of ["local", "sample", "chatgpt"]) expect(view(reported, true, path)).toBe("");
  expect(view({ basis: "catalog-estimate", usd: 0.000002 }, true, "configured")).toContain("Estimated token cost · $0.000002");
  expect(view({ basis: "catalog-range", low: 0.03, high: 0.06 })).toContain("$0.03 to $0.06");
  expect(view({ basis: "unknown", reason: "pricing" })).toContain("no price");
  expect(view({ basis: "catalog-range", low: 0.06, high: 0.03 })).toContain("Cost unknown");
  expect(view({ basis: "provider-reported", usd: "<img>" })).not.toContain("<img>");
});

test("the direct request starters teach the opening, show it before consent and flag a description instead", () => {
  const starters = industryStarters();
  const requests = ["weave-to-wear","patient-lifecycle","future-of-work","digital-payments","sustainable-communities","infotainment","digital-citizens-rights","public-private-collaboration"];
  for (const id of requests) {
    const pack = starters.find(row => row.id === id)!;
    const fields = new FormData();
    expect(readReplyRules(fields, pack.exampleChecks)).toBeUndefined();
    const option = replyRuleFields({}, { pack });
    const opening = pack.exampleChecks.startsWith;
    expect.soft(opening, id).toMatch(/^Please (?:provide|confirm|send|check|assign|add|tell|supply)\b/);
    expect.soft(option, id).toContain(`Start with “${opening}”`);
    expect.soft(pack.task, id).toContain(`“${opening}”`);
    fields.set("suggestedPhrase", pack.examplePhrase);
    const checks = replyRules.parse(readReplyRules(fields, pack.exampleChecks));
    expect.soft(checks.startsWith, id).toBe(opening);
    const indirect = "Please ask someone to " + sampleReplies[pack.id].slice("Please ".length);
    expect.soft(matchReplyRules(indirect, checks), id).toContainEqual({ kind: "startsWith", passed: false });
    const sample = sampleReplies[pack.id];
    expect.soft(matchReplyRules(sample, checks).every(item => item.passed), id).toBe(true);
    const description = "I drafted the request. " + sample;
    expect.soft(matchReplyRules(description, checks), id).toContainEqual({ kind: "startsWith", passed: false });
    fields.set("startsWith", "Would you");
    expect(readReplyRules(fields, pack.exampleChecks)).toEqual({ startsWith: "Would you" });
  }
});

test.each([
  ["digital-citizens-rights", "Please tell us which office is responsible for the request."],
  ["weave-to-wear", "Please provide the source for a linen roll."],
  ["networked-ecosystems", "Contact date and review date are missing."],
  ["public-private-collaboration", "Please supply the date for Review B. Include the review letter. The log states that no award is recorded."],
  ["drug-discovery", "R1 has a reviewer. R2 has no reviewer listed."],
  ["patient-lifecycle", "Please confirm the time of the incomplete visit by ID: Visit B."],
  ["higher-education", "A seminar and a lab share Room 3 at 10 on Monday."]
])("the suggested %s rules flag known omissions or changes of meaning", (id, answer) => {
  const pack = industryStarters().find(row => row.id === id)!;
  const rules = { include: pack.examplePhrase, ...pack.exampleChecks };
  expect(matchReplyRules(answer, rules).every(item => item.passed)).toBe(false);
  expect(matchReplyRules(sampleReplies[pack.id], rules).every(item => item.passed)).toBe(true);
});

test.each(["public-private-collaboration", "digital-citizens-rights", "patient-lifecycle"])(
  "%s asks for a record ID without suggesting another document", id => {
    const job = industryStarters().find(row => row.id === id)!.task;
    expect(job).toMatch(/\bID\b/);
    expect(job).not.toMatch(/\bletter\b/i);
  }
);

// Written for the changed facts, independent of live model output. Never sent to a model.
const changedReplies: Record<keyof typeof sampleReplies, string> = {
  "farm-to-fork": "Crate B needs a lot number.",
  "weave-to-wear": "Please provide the source for cotton roll C.",
  "material-to-machines": "Fan N needs a receipt.",
  "source-to-sustenance": "The survey date is missing for Plot East.",
  "ubiquity-to-utility": "Office A used 20 kWh more in July than June.",
  "sip-to-sanitation": "Sample W1 needs a date.",
  "digital-health-record": "Please review Record A for a missing consent reference.",
  "wellness-management": "Workshop B starts at 4 pm on Friday in Room 8.",
  "patient-lifecycle": "Please confirm the time of Visit B.",
  "clinical-lifecycle": "Form 1 and form 3 each need a signature.",
  "professional-practice": "Five forms await review. Can you confirm the room booking?",
  "life-technology": "The new keyboard shortcuts are available. The contrast checks are still open.",
  "drug-discovery": "R1 has no reviewer listed.\nR2 is approved for filing.",
  "clinical-trials": "Certificate S needs a date.",
  "specialized-medicine": "Box A lacks an invoice reference.",
  "future-of-work": "Please send the desk request.",
  "digital-payments": "Please check P8 for 30. It appears twice.",
  "no-poverty": "The help desk opens Wednesday. You can apply from Friday.",
  "circular-economy": "The unused budget is 25, which is 5 above the claimed savings. Savings unconfirmed.",
  "blockchain": "E6 appears twice.",
  "k12-pm3": "Our library visit is on Tuesday at noon. Please bring a notebook.",
  "higher-education": "Lab B and seminar D both need Room 5 on Tuesday at 11.",
  "skills-training": "Bring the practice file.\nProvided by the course — a notebook and a laptop.",
  "specialized-education": "What did you learn about drawing?\nHow did your group approach storytelling?",
  "differently-abled": "The video needs captions.",
  "sustainable-communities": "Please assign a human reviewer for simulation A and simulation C.",
  "sustainable-ports": "Booking R has a slot.\nBooking Q is waiting for a slot.",
  "sustainable-real-estate": "Ticket 8 is closed. Tickets 9 and 10 are open.",
  "virtual-infrastructure": "The difference is 4 hosts.",
  "privacy-security-mobility": "Set aside the passenger name. It is unknown whether seat number and departure time can identify someone together. That depends on who has the booking list.",
  "freight-3pl-warehouse": "Parcel A is delayed. We have no confirmed date yet.",
  "cognition-to-intelligence": "Report A counts all page views. Report B counts distinct visitors. One visitor can view multiple pages.",
  "networked-ecosystems": "Schema missing\nReview date missing",
  "os-sustainable-outcomes": "The team agreed to run a pilot. The training team will lead it. The budget is still open.",
  "infotainment": "Please add the source for the article.",
  "partnerships-prosperity": "Partner A has yet to reply.\nPartner B agreed to share a draft.",
  "digital-citizens-rights": "Please tell us the topic for request K.",
  "dance-of-democracy": "The meeting is on Thursday at 6 pm in Room 2.",
  "petition-to-law": "The proposal was filed. No review or vote is recorded.",
  "citizen-services": "Desk B opens weekdays from 10 to 4 and closes on holidays.",
  "public-private-collaboration": "Please supply the date for Review A. The award decision is pending."
};

test.each([
  ["digital-health-record", 1, "Please review Record B and Record A for a missing consent reference."],
  ["digital-health-record", 2, "Please review Record A and Record B for a missing consent reference."],
  ["digital-health-record", 1, "Please review Record B. Its missing consent reference means permission was denied."],
  ["digital-health-record", 2, "Please review Record A. Its missing consent reference means permission was denied."],
  ["sip-to-sanitation", 1, "Sample W2 has no date. What is the purpose of the water sampling schedule?"],
  ["sip-to-sanitation", 2, "Is Sample W1 missing a date?"],
  ["clinical-trials", 1, "Certificate T has no date. Can you review it?"],
  ["clinical-trials", 2, "Does Certificate S need a date?"],
  ["digital-health-record", 1, "Record A has a missing reference. Record B lists consent C2."],
  ["digital-health-record", 2, "Record A lists consent C1. Record B has no consent reference."],
  ["circular-economy", 1, "The budget has 30 left. Actual savings are 10 less than the claim."],
  ["circular-economy", 2, "The budget has 25 left. Savings exceed the claim by 5."],
  ["privacy-security-mobility", 2, "The seat number directly identifies someone. Passenger name and departure time cannot identify a passenger."],
  ["clinical-lifecycle", 1, "Form 2 and Form 1 need a signature."],
  ["clinical-lifecycle", 1, "Form 2 and Form 3 need a signature."],
  ["dance-of-democracy", 2, "The public meeting is scheduled for Thursday at 6 pm."],
  ["petition-to-law", 2, "The proposal was filed. No review or vote took place."],
  ["drug-discovery", 1, "R1: no reviewer listed\nR2: approved for filing"],
  ["sustainable-ports", 1, "Booking R: has a time slot\nBooking Q: waiting for a time slot"],
  ["skills-training", 2, "Bring:\n- Notebook\n- Laptop\nProvided:\n- Practice file"]
] as const)("the %s example %i flags a known wrong answer even when the key nouns are present", (id, variant, answer) => {
  const pack = industryStarters().find(row => row.id === id)!;
  const rules = variant === 1 ? { include: pack.examplePhrase, ...pack.exampleChecks } : pack.alternativeChecks;
  expect(matchReplyRules(answer, rules).some(rule => !rule.passed)).toBe(true);
});

test("the Mobility task asks the model to find the identifying field and reason about the pair", () => {
  const task = industryStarters().find(row => row.id === "privacy-security-mobility")!.task;
  expect(task).not.toMatch(/passenger name|booking list|say it is unknown/i);
  expect(task).toMatch(/(which|identify|find).+field/i);
});

test("each pack flags replays in both directions and accepts the corresponding example", () => {
  const packs = industryStarters();
  expect(packs).toHaveLength(41);
  for (const pack of packs) {
    const checks = replyRules.parse(pack.alternativeChecks);
    if (pack.id === "digital-health-record") {
      expect(pack.task).toContain("“Please review”");
      expect(pack.exampleChecks.startsWith).toBe("Please review Record B");
      expect(checks.startsWith).toBe("Please review Record A");
    } else expect.soft(checks.startsWith, pack.id).toBe(pack.exampleChecks.startsWith);
    const complete = (text: string) => matchReplyRules(text, checks).every(rule => rule.passed);
    expect.soft(complete(changedReplies[pack.id]), pack.id).toBe(true);
    expect.soft(complete(sampleReplies[pack.id]), pack.id).toBe(false);
    const original = { include: pack.examplePhrase, ...pack.exampleChecks };
    const matchesFirst = (text: string) => matchReplyRules(text, original).every(rule => rule.passed);
    expect.soft(matchesFirst(sampleReplies[pack.id]), pack.id).toBe(true);
    expect.soft(matchesFirst(changedReplies[pack.id]), pack.id).toBe(false);
  }
});

test("a two-draft review shows separate rules without promising to save a repeat task", () => {
  const inputs = [{ example: "One", checks: { requiredTerms: "A" } }, { example: "Two", checks: { requiredTerms: "B" } }];
  const html = reviewPair({ provider: "stub", children: [{ systemPrompt: "Job", file: "one.txt", prompt: "One" }] }, inputs);
  expect(html).toContain('id="checkPreview1"');
  expect(html).toContain('id="checkPreview2"');
  expect(html).not.toContain("save the task after review");
  expect(html).toContain("out of both requests");
});

test("a single draft can switch between exactly two pack examples and their independent checks", () => {
  expect(exampleChoice(general, draftFor(general), general.example)).toBeUndefined();
  for (const pack of industryStarters()) {
    const draft = draftFor(pack);
    const first = exampleChoice(pack, draft, pack.example);
    const second = exampleChoice(pack, draft, pack.alternative.example);
    expect(first, pack.id).toEqual({ changed: false, next: pack.alternative.example, checks: { include: pack.examplePhrase, ...pack.exampleChecks } });
    expect(second, pack.id).toEqual({ changed: true, next: pack.example, checks: pack.alternativeChecks });
    for (const field of ["job", "never", "check"]) {
      const own = { ...draft, [field]: "My own brief" };
      expect(exampleChoice(pack, own, pack.example)?.next, pack.id).toBeUndefined();
      expect(exampleChoice(pack, own, pack.alternative.example), pack.id).toBeUndefined();
    }
    for (const value of [pack.example + " ", pack.alternative.example + " ", "Something else"]) {
      expect(exampleChoice(pack, draft, value), pack.id).toBeUndefined();
    }
  }
});

test("each pack can change the facts and show both review notes only with the two matching examples", () => {
  const originalPairs = new Set<string>();
  for (const pack of industryStarters()) {
    const draft = draftFor(pack);
    const next = changedExample(pack, draft, pack.example);
    expect(next?.example, pack.id).toBeTruthy();
    expect(next.example).not.toBe(pack.example);
    expect(next.check).toBeTruthy();
    expect(next.check).not.toBe(pack.check);
    for (const shared of [pack.task, draft.audience, draft.style, pack.never, pack.example, next.example]) {
      for (const note of [pack.check, next.check]) expect.soft(shared, pack.id).not.toContain(note);
    }
    originalPairs.add(next.example);
    const drafts = [{ example: pack.example }, { example: next.example }];
    const result = { children: [1, 2].map(i => ({ text: "Draft " + i, file: i + ".txt", replySha256: "a".repeat(64) })),
      state: "separate", parentTaskId: "b".repeat(64) };
    const show = () => pairResult(result, { drafts }, null, pack, draft);
    expect(show()).toContain("What should change?");
    expect(show()).toContain(esc(pack.check));
    expect(show()).toContain(esc(next.check));
    drafts[1].example += " changed";
    expect(show()).not.toContain("What should change?");
    drafts[1].example = next.example;
    drafts[0].example += " changed";
    expect(show()).not.toContain("What should change?");
    expect(changedExample(pack, draft, drafts[0].example)).toBeUndefined();
    for (const key of ["job", "check", "never"]) {
      expect(changedExample(pack, { ...draft, [key]: "edited" }, pack.example)).toBeUndefined();
    }
  }
  expect(originalPairs.size).toBe(41);
  expect(changedExample(general, draftFor(general), general.example)).toBeUndefined();
});

test("the dashboard check accepts the units exactly as they appear in each report", () => {
  const pack = industryStarters().find(row => row.id === "cognition-to-intelligence")!;
  const rules = { include: pack.examplePhrase, ...pack.exampleChecks };
  const correct = "Report A counts distinct users. Report B counts all visits. A returning visitor may count more than once in B.";
  expect(matchReplyRules(correct, rules).every(item => item.passed)).toBe(true);
  expect(matchReplyRules("Report A and report B both count visits.", rules).every(item => item.passed)).toBe(false);
});

test.each([
  ["drug-discovery", "R1", "R2"],
  ["skills-training", "Bring", "Provided"],
  ["specialized-education", "Which", "How"],
  ["sustainable-ports", "Booking Q", "Booking R"],
  ["networked-ecosystems", "Contact", "Review date"],
  ["partnerships-prosperity", "Partner A", "Partner B"]
] satisfies [keyof typeof sampleReplies, string, string][])("the website keeps the two requested lines distinct for %s", (id, left, right) => {
  const lines = sampleReplies[id].split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]!.startsWith(left)).toBe(true);
  expect(lines[1]!.startsWith(right)).toBe(true);
});

test("the website gives a direct request using only supplied facts in the linen example", () => {
  expect(sampleReplies["weave-to-wear"]).not.toMatch(/recycl|sustainable/i);
  expect(sampleReplies["weave-to-wear"]).toMatch(/please.*source.*linen roll L/i);
});
