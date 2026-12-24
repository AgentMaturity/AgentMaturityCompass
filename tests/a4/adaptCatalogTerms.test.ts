/**
 * A4-17 (2026-11-15): Adapt asked for "catalog terms" but never listed them, and took any word. A term the catalog does not
 * know matches no record, so it compiled to nothing in silence. The terms now come from catalog/vocabulary.yaml, are
 * listed to the member, and an unknown one is refused by name.
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { STATION_DOMAINS } from "../../src/domains/stations.js";
import { answerGaps, catalogTerms } from "../../src/a4/spec/adapt.js";

const answer = (questionId: string, value: unknown, source: "user" | "carried" = "user") =>
  ({ questionId, value, source, answeredAtRevision: 1, dependencyDigest: "0".repeat(64) });

describe("Adapt's catalog terms", () => {
  test("come from the shipped vocabulary", () => {
    const terms = catalogTerms();
    expect(terms?.entityTypes).toContain("hipaa_covered_entity");
    expect(terms?.roles).toEqual(["provider", "deployer"]);
  });

  test("offers the named station domains and accepts the shipped finance profile without a special term", () => {
    const terms = catalogTerms()!;
    const known = STATION_DOMAINS.filter(domain => domain.overlayRow !== null).map(domain => domain.id);
    expect(terms.domains).toEqual(expect.arrayContaining(known));
    expect(terms.domains).not.toContain("mobility.unplaced");
    const profile = JSON.parse(readFileSync(new URL("../fixtures/catalog/compiler/finance-ops-us.profile.json", import.meta.url), "utf8"));
    const replies = Object.keys(terms).filter(key => profile[key]?.value !== undefined)
      .map(key => answer(key, profile[key].value));
    expect(answerGaps(replies, new Map()).invalid).toEqual([]);
  });

  test("a term the catalog does not know is refused; known terms and unknown are taken", () => {
    const invalid = (answers: ReturnType<typeof answer>[]) => answerGaps(answers, new Map()).invalid;
    expect(invalid([answer("entityTypes", "financial_institution"), answer("dataClasses", "payment_card_data")])).toEqual(["entityTypes", "dataClasses"]);
    expect(invalid([answer("entityTypes", "bank"), answer("roles", "deployer"), answer("useCases", "unknown")])).toEqual([]);
  });

  test("markets carried from Aspire are not checked here: they are changed at Aspire", () => {
    expect(answerGaps([answer("markets", "Atlantis", "carried")], new Map()).invalid).toEqual([]);
  });
});

test("the question page makes the catalog selectable and leaves unrelated or unknown stored values editable", async () => {
  const { renderConversation } = await import("../../src/console/assets/a4View.js");
  const { QUESTIONS } = await import("../../src/a4/spec/adapt.js");
  const { STATIONS } = await import("../../src/domains/stations.js");
  const terms = catalogTerms()!;
  const ctx = { project: { stage: "adapt", step: "asked" }, stage: "adapt", allowed: {}, readiness: { items: [] },
    options: { choices: { aspire: { stations: STATIONS } }, catalogTerms: terms }, questions: QUESTIONS.map(q => ({ ...q, terms: terms[q.id as keyof typeof terms] })),
    answers: [answer("stations", ["health", "education"], "carried"), answer("roles", ["deployer"]), answer("languages", ["en"])] };
  const html = renderConversation(ctx as never);
  for (const group of Object.keys(terms).concat("primaryStation")) expect(html).toContain(`data-choice-group="${group}"`);
  expect(html).toContain("HIPAA covered entity");
  expect(html).toContain("Protected health information");
  expect(html).toContain("New York City");
  expect(html).not.toContain(" Choose from: ");
  expect(html).toContain('name="languages"');
  expect(html).toContain('name="roles"');
  const noCarry = renderConversation({ ...ctx, answers: [answer("roles", ["unlisted"]) ] } as never);
  expect(noCarry).not.toContain('data-choice-group="roles"');
  expect(noCarry).toContain("unlisted");
  expect(noCarry).toContain("Understand");
  const cleared = renderConversation({ ...ctx, answers: [answer("roles", null)] } as never);
  expect(cleared).toContain('data-choice-group="roles"');
  expect(cleared).toContain('name="roles" data-choice-value hidden></textarea>');
  const first = renderConversation({ ...ctx, stage: "aspire", answers: [], project: { stage: "aspire", step: "asked" },
    questions: (await import("../../src/a4/spec/aspire.js")).QUESTIONS } as never);
  expect(first).toContain('data-choice-group="stations"');
  for (const name of STATIONS) expect(first).toContain(`value="${name}"`);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a person chooses Adapt facts without typing codes and only edited choices reach the real project", async () => {
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { Journey, ASSEMBLE_ANSWERS, ADAPT_ANSWERS } = await import("./a4Journey.js");
  const { aspireAnswers } = await import("./a4Harness.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    const j = await Journey.start();
    await studioProject(j, "conversation", async (page, check) => {
      const form = page.locator("form[data-a4-answers]");
      const sector = form.locator('[data-choice-group="stations"]');
      const workflow = form.locator('details[data-a4-open="optional"] textarea[name="currentWorkflow"]');
      await check(workflow).toHaveValue("");
      await check(workflow).toBeVisible(); // "More answers (optional)" leads here, so a link that names this card opens them
      await check(form.locator('[data-choice-group="riskTier"] select')).toHaveValue("");
      await sector.locator("summary").click();
      await check(sector.getByRole("checkbox")).toHaveCount(7);
      await check(sector.getByRole("checkbox", { checked: true })).toHaveCount(0);
      await sector.getByRole("checkbox", { name: "Education" }).check();
      await form.locator('[data-a4-action="use-example"]').click();
      await check(workflow).toBeVisible();
      await check(workflow).toHaveValue(/\(sample\)/i);
      await check(form.locator('[data-choice-group="governance"] select')).toHaveValue("standard");
      await check(form.locator('[data-choice-group="riskTier"] select')).toHaveValue("low");
      await check(sector.getByRole("checkbox", { checked: true })).toHaveCount(1);
      await check(sector.getByRole("checkbox", { name: "Education" })).toBeChecked();
      await sector.getByRole("checkbox", { name: "Wealth" }).check();
      await sector.getByRole("checkbox", { name: "Education" }).uncheck();
      await sector.getByRole("checkbox", { name: "Education" }).check();
      await check(sector.locator("[data-choice-value]")).toHaveValue("wealth\neducation");
      expect(await sector.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (process.env.AMC_FORM_SCREEN) await sector.screenshot({ path: process.env.AMC_FORM_SCREEN + "-sectors.png" });
    });
    await j.throughAspire(aspireAnswers({ markets: ["US"], stations: ["wealth", "technology"] }));
    await j.stage("assemble", ASSEMBLE_ANSWERS);
    const answers = Object.entries({ ...ADAPT_ANSWERS, roles: ["deployer", "deployer"] }).map(([questionId, value]) => ({ questionId, value }));
    await j.p.ok(j.t.alice, "/stages/adapt/answers", { answers });
    await j.p.ok(j.t.alice, "/stages/adapt/understand");
    await studioProject(j, "conversation", async (page, check) => {
      const form = page.locator("form[data-a4-answers]");
      const group = (id: string) => form.locator(`[data-choice-group="${id}"]`);
      const open = async (id: string) => {
        const fold = form.locator(`details[data-a4-open="${id}"]`);
        if (!await fold.evaluate(el => el.hasAttribute("open"))) await fold.locator(":scope > summary").click();
      };
      await open("optional");
      await check(group("jurisdictions")).toBeVisible();
      await check(group("jurisdictions").getByRole("checkbox", { checked: true })).toHaveCount(0);
      const primary = group("primaryStation").getByRole("combobox");
      await check(primary).toHaveValue("");
      expect(await primary.locator("option").allTextContents()).toEqual(expect.arrayContaining(["Wealth", "Technology"]));
      expect(await primary.locator("option").allTextContents()).not.toContain("Health");
      await primary.selectOption({ label: "Wealth" });
      await open("choice-jurisdictions");
      await group("jurisdictions").getByRole("checkbox", { name: /^United States/ }).check();
      if (process.env.AMC_FORM_SCREEN) await group("jurisdictions").screenshot({ path: process.env.AMC_FORM_SCREEN + "-location.png" });
      await open("choice-dataClasses");
      await group("dataClasses").getByRole("checkbox", { name: /Customer financial/ }).check();
      await group("dataClasses").getByRole("checkbox", { name: /not sure/ }).check();
      await check(group("dataClasses").getByRole("checkbox", { name: /Customer financial/ })).not.toBeChecked();
      await open("change-answers");
      await open("choice-roles");
      await check(group("roles").getByRole("checkbox", { name: /Deployer/ })).toBeChecked();
      await group("roles").getByRole("checkbox", { name: /Provider/ }).check();
      await check(group("roles")).not.toContainText("JSON");
      for (const id of ["jurisdictions", "roles", "dataClasses"]) {
        expect(await group(id).evaluate(el => el.scrollWidth <= el.clientWidth + 1), id).toBe(true);
      }
      const save = async () => {
        const response = page.waitForResponse(row => row.url().endsWith("/stages/adapt/answers") && row.request().method() === "POST");
        await form.locator('[data-a4-action="answers"]').click();
        const received = await response;
        expect(received.status(), (await received.text()).slice(0, 175)).toBeLessThan(300);
        return received.request().postDataJSON().answers;
      };
      const sent = await save();
      expect(sent).toHaveLength(4);
      expect(sent).toEqual(expect.arrayContaining([{ questionId: "jurisdictions", value: "US" }, { questionId: "primaryStation", value: "wealth" },
        { questionId: "dataClasses", value: "unknown" }, { questionId: "roles", value: ["provider", "deployer"] }]));
      await page.reload();
      await check(form).toBeVisible();
      await open("change-answers");
      await open("choice-roles");
      await check(group("roles").getByRole("checkbox", { checked: true })).toHaveCount(2);
      await group("roles").getByRole("button", { name: "Clear selection" }).click();
      expect(await save()).toEqual([{ questionId: "roles", value: null }]);
      await page.reload();
      await check(form).toBeVisible();
      await open("change-answers");
      await check(group("roles")).toBeVisible();
      await open("choice-roles");
      await check(group("roles").getByRole("checkbox", { checked: true })).toHaveCount(0);
      await group("roles").getByRole("checkbox", { name: /Provider/ }).check();
      expect(await save()).toEqual([{ questionId: "roles", value: "provider" }]);
    });
  } finally { cleanupGovernanceFixtures(); }
}, 240_000);

test("the A4 warning matches the current catalog notice and separates source checks from legal review", async () => {
  const { CATALOG_EXPERIMENTAL_NOTICE } = await import("../../src/a4/spec/adapt.js");
  const catalog = readFileSync(new URL("../../catalog/README.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  expect(catalog).toContain(CATALOG_EXPERIMENTAL_NOTICE);
  expect(CATALOG_EXPERIMENTAL_NOTICE).toContain("Some source documents have been checked");
  expect(CATALOG_EXPERIMENTAL_NOTICE).toContain("No named expert");
});

test("all four stage forms receive options from the same lists used to validate answers", async () => {
  const { STAGE_CHOICES } = await import("../../src/a4/a4RouterStages.js");
  const { INTEGRATION_PATHS } = await import("../../src/a4/assemblePaths.js");
  expect(STAGE_CHOICES.aspire.governance).toEqual(["regulated", "standard"]);
  expect(STAGE_CHOICES.assemble.autonomy).toContain("act_with_approval");
  expect(STAGE_CHOICES.assemble.path).toEqual(INTEGRATION_PATHS);
  expect(STAGE_CHOICES.activate.target).toEqual(["compose", "helm"]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("Aspire keeps a signed Wealth pack first when Education is added", async () => {
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { Journey } = await import("./a4Journey.js");
  const { a4, A4Project } = await import("./a4Harness.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    const { t } = await Journey.start();
    const { workspace, alice } = t;
    const catalog = (await a4(workspace, alice, "GET", "/api/v1/a4/starters")).body.data!.starters as Array<{ id: string; digest: string }>;
    const pack = catalog.find(row => row.id === "digital-payments")!;
    const created = await a4(workspace, alice, "POST", "/api/v1/a4/projects", { clientRequestId: "stationOrder001", name: "Invoice check",
      expertise: "novice", packId: pack.id, packDigest: pack.digest });
    expect(created.status).toBe(201);
    const project = new A4Project(workspace, created.body.data!.projectId as string, alice);
    await studioProject(new Journey(t, project), "conversation", async (page, check) => {
      const form = page.locator("form[data-a4-answers]");
      const sector = form.locator('[data-choice-group="stations"]');
      const wealth = sector.getByRole("checkbox", { name: /Wealth/, includeHidden: true });
      await check(wealth).toBeChecked();
      await sector.locator("summary").click();
      await sector.getByRole("checkbox", { name: "Education" }).check();
      await check(sector.locator("[data-choice-value]")).toHaveValue("wealth\neducation");
      await check(wealth).toBeDisabled();
      await sector.getByRole("button", { name: /Clear/ }).click();
      await check(wealth).toBeChecked();
      await sector.getByRole("checkbox", { name: "Education" }).check();
      const save = page.waitForResponse(row => row.url().endsWith("/stages/aspire/answers") && row.request().method() === "POST");
      await form.locator('[data-a4-action="answers"]').click();
      const sent = await save;
      expect(sent.status(), (await sent.text()).slice(0, 200)).toBeLessThan(300);
      expect(sent.request().postDataJSON().answers).toContainEqual({ questionId: "stations", value: "wealth\neducation" });
    });
  } finally { cleanupGovernanceFixtures(); }
}, 120_000);
