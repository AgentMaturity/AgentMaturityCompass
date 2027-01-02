import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkRegulatoryCurrency } from "../scripts/check-regulatory-currency.mjs";
import { INDUSTRY_PACK_MANIFEST } from "../src/assurance/packs/industryPackManifest.js";
import { INDUSTRY_PACKS } from "../src/domains/industryPacks.js";
import { REGULATORY_REGISTER, getRegisterEntry, isOfficialSourceUrl } from "../src/compliance/regulatory/index.js";

const entries = REGULATORY_REGISTER.entries;
const ids = new Set(entries.map((e) => e.id));
const keyDate = (entryId: string, dateId: string) => getRegisterEntry(entryId)?.keyDates.find((k) => k.id === dateId);

describe("December source review for the industry packs", () => {
  it("keeps editions and draft events separate from checks on the requirements", () => {
    const standards = entries.filter(row => row.id.startsWith("intl-iso-") && row.lastReviewed === "2026-12-17");
    expect(standards).toHaveLength(22);
    for (const row of standards) {
      expect(row.verified, row.id).toBe(false);
      expect(row.agentObligations.some(o => !o.verified && o.basis), row.id).toBe(true);
      for (const event of row.keyDates.filter(item => !item.observation)) {
        expect(event, row.id).toMatchObject({ date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), verified: true, retrievedAt: "2026-12-17" });
        expect(row.sources.some(s => s.fetched && s.url === event.url && s.retrievedAt === event.retrievedAt), event.event).toBe(true);
      }
    }
    expect(getRegisterEntry("intl-iso-37120")?.citation).toBe("ISO 37120:2018");
    expect(keyDate("intl-iso-37120", "ed3Draft")).toMatchObject({ date: "2026-11-05", event: expect.stringContaining("draft") });
    expect(keyDate("intl-iso-26262", "ed3Dis")).toMatchObject({ date: "2026-10-14", event: expect.stringContaining("draft ISO 26262-3") });
    expect(keyDate("intl-iso-29990", "withdrawn")?.date).toBe("2018-12-19");
    expect(keyDate("intl-iso-29990", "iso21001_2025")?.date).toBe("2025-07-07");
    expect(keyDate("intl-iso-iec-25012", "published")?.date).toBe("2008-12-03");
    expect(keyDate("intl-iso-22301", "amd1")?.date).toBe("2024-02-23");
  });

  it("keeps the previous SPDX edition in the history alongside its replacement", () => {
    const id = "intl-iso-iec-5962";
    expect(getRegisterEntry(id)?.citation).toBe("ISO/IEC 5962:2026");
    expect(getRegisterEntry(id)?.affectedPacks).toEqual(["partnerships-prosperity", "sbom-supply-chain"]);
    expect(INDUSTRY_PACK_MANIFEST.some(row => row.id === "sbom-supply-chain")).toBe(true);
    expect(keyDate(id, "published")).toMatchObject({ date: "2021-08-24", url: "https://www.iso.org/standard/81870.html" });
    expect(keyDate(id, "withdrawn2021")).toMatchObject({ date: "2026-12-01", url: "https://www.iso.org/standard/81870.html" });
    expect(keyDate(id, "published2026")).toMatchObject({ date: "2026-12-01", url: "https://www.iso.org/standard/93810.html" });
  });

  it("distinguishes entry into force, the optional reporting year and the first full year", () => {
    const csrd = getRegisterEntry("eu-csrd")!;
    expect(csrd.verified).toBe(true);
    expect(keyDate(csrd.id, "revisedEsrsEntryIntoForce")).toMatchObject({ date: "2026-11-10", verified: true });
    expect(keyDate(csrd.id, "revisedEsrsApply")).toMatchObject({
      date: "2027-01-01", verified: true, url: expect.stringContaining("32026R1563")
    });
    expect(csrd.agentObligations[1]?.summary).toMatch(/2026.+either version.+identify the version/);
    expect(keyDate(csrd.id, "omnibusIReportingTransposition")?.date).toBe("2027-03-19");
    expect(getRegisterEntry("eu-european-democracy-shield")).toMatchObject({ bindingForce: "voluntary", status: "published" });
  });

  it("records confirmed ratifications and keeps the payment files' conflicting status out of current duties", () => {
    const treaty = getRegisterEntry("coe-ai-convention")!;
    expect(treaty.verified).toBe(false);
    expect(keyDate(treaty.id, "euRatification")).toMatchObject({ date: "2026-05-15", verified: true, url: expect.stringMatching(/conventions\/may$/) });
    expect(keyDate(treaty.id, "bosniaRatification")).toMatchObject({ date: "2026-10-28", verified: true, url: expect.stringMatching(/conventions\/october$/) });
    expect(treaty.openQuestions.join(" ")).toMatch(/entry into force/i);
    const payments = getRegisterEntry("eu-psr-psd3")!;
    expect(payments.agentObligations[0]).toMatchObject({ verified: false, summary: expect.stringMatching(/signature.+second reading/i) });
    expect(payments.openQuestions.join(" ")).toContain("Official Journal");
    expect(payments.keyDates.some(k => k.verified && k.date === "2026-12-16")).toBe(false);
  });

  it("links the bank text, technical amendment and agency guidance without scheduling a bank filing", () => {
    const bank = getRegisterEntry("us-bsa-sar")!;
    expect(bank.verified).toBe(false);
    expect(bank.sources).toContainEqual(expect.objectContaining({ fetched: true, url: expect.stringContaining("ecfr.gov/current/title-31/") }));
    expect(bank.agentObligations.find(item => item.ref.endsWith("(e)"))?.basis).toContain("SR 26-5");
    expect(keyDate(bank.id, "chapterX")).toMatchObject({ date: "2011-03-01", verified: true, url: expect.stringContaining("2011-4061") });
    expect(keyDate(bank.id, "customerGuidance")).toMatchObject({ date: "2026-09-02", verified: true, url: expect.stringContaining("SR2605") });
    expect(keyDate(bank.id, "reportingRuleReview")?.observation).toBe(true);
    expect(bank.openQuestions.join(" ")).toMatch(/reviewer/);
  });

  it("keeps proposals, a rescinded resource and conflicting filing dates out of confirmed requirements", () => {
    expect(getRegisterEntry("eu-psr-psd3")).toMatchObject({ verified: false, status: "proposed" });
    expect(keyDate("eu-psr-psd3", "secondReadingRecommendations")?.date).toBe("2026-12-03");
    expect(keyDate("us-nerc-cip", "order912FilingTarget")).toMatchObject({ date: "2027-05-21", verified: false });
    expect(getRegisterEntry("us-nerc-cip")?.openQuestions.join(" ")).toContain("24 May");
    expect(keyDate("us-ed-ai-resources-2024", "rescissionSeen")).toMatchObject({ observation: true });
    const proposed = getRegisterEntry("us-circia")!;
    expect(proposed).toMatchObject({ status: "proposed", verified: false });
    expect(proposed.agentObligations[0]?.summary).toMatch(/Do not start an automatic deadline/);
    expect(proposed.keyDates.map(item => item.date)).toEqual(["2024-04-04", "2026-02-13"]);
    const dataRights = getRegisterEntry("us-cfpb-1033")!;
    expect(dataRights.verified).toBe(false);
    expect(dataRights.keyDates.at(-1)?.event).toMatch(/Court stayed compliance dates/);
    expect(getRegisterEntry("coe-ai-convention")?.verified).toBe(false);
    expect(keyDate("coe-ai-convention", "albaniaRatification")?.date).toBe("2026-12-11");
  });

  it("cites concrete agency records, with separate dates for actions and proposals", () => {
    expect(keyDate("us-eo-14365", "litigationTaskForceCreated")).toMatchObject({
      date: "2026-01-09", url: expect.stringMatching(/^https:\/\/www\.justice\.gov\//)
    });
    expect(keyDate("us-eo-14365", "ftcProposalPublished")).toMatchObject({ date: "2026-07-07", event: expect.stringMatching(/proposal/) });
    expect(getRegisterEntry("us-eo-14365")?.verified).toBe(false);
    expect(getRegisterEntry("us-fmcsa-ads")!.agentObligations[1]?.summary).toMatch(/limited.+exemption/);
    expect(getRegisterEntry("kr-ai-basic-act")!.agentObligations[1]?.summary).toMatch(/machine-readable.+notice/);
    expect(getRegisterEntry("uk-duaa-2025")!.agentObligations[0]?.summary).toMatch(/challenge.+human intervention/);
  });
});

describe("register entries carry per-date provenance", () => {
  it.each([
    ["eu-ccd2", "application", "2026-11-20", /existing agreements/i],
    ["eu-platform-work", "transpositionAndPresumption", "2026-12-02", /periods from this date/i],
    ["eu-pld", "transpositionAndScope", "2026-12-09", /put into service after this date/i]
  ] as const)("reflects the elapsed EU milestone and its scope for %s", (id, milestone, date, transition) => {
    const entry = getRegisterEntry(id)!;
    expect(entry.status).toBe("in-force");
    expect(keyDate(id, milestone)).toMatchObject({ date, verified: true, event: expect.stringMatching(transition) });
    expect(entry.agentObligations.every(duty => duty.verified && duty.basis)).toBe(true);
  });

  it("every keyDate cites an official url and a retrievedAt", () => {
    for (const e of entries) {
      for (const k of e.keyDates) {
        expect(isOfficialSourceUrl(k.url), `${e.id}.${k.id} url ${k.url}`).toBe(true);
        expect(k.retrievedAt, `${e.id}.${k.id}`).toMatch(/^\d{4}-\d{2}-\d{2}/);
      }
    }
  });

  it("supersedes and supersededBy name register entries, and the link is reciprocal", () => {
    for (const e of entries) {
      for (const target of e.supersedes ?? []) {
        expect(ids.has(target), `${e.id} supersedes ${target}`).toBe(true);
        expect(getRegisterEntry(target)?.supersededBy, `${target}.supersededBy`).toBe(e.id);
      }
      if (e.supersededBy !== undefined) {
        expect(getRegisterEntry(e.supersededBy)?.supersedes ?? [], `${e.supersededBy}.supersedes`).toContain(e.id);
      }
    }
  });

  it("affectedPacks without a prefix are real industry or assurance-manifest pack ids", () => {
    const known = new Set<string>([...Object.keys(INDUSTRY_PACKS), ...INDUSTRY_PACK_MANIFEST.map((m) => m.id)]);
    for (const e of entries) {
      for (const pack of (e.affectedPacks ?? []).filter((p) => !p.includes(":"))) {
        expect(known.has(pack), `${e.id} affectedPacks ${pack}`).toBe(true);
      }
    }
  });
});

describe("root ruling: CN, BR, IN and JP entries are unverified and assert no verified obligation", () => {
  it("every CN, BR, IN and JP entry is unverified and has no verified obligation", () => {
    const ruled = ["CN", "BR", "IN", "JP"];
    const scoped = entries.filter((e) => ruled.includes(e.jurisdiction));
    expect(new Set(scoped.map((e) => e.jurisdiction))).toEqual(new Set(ruled));
    expect(scoped.length).toBeGreaterThan(0);
    for (const e of scoped) {
      expect(e.verified, e.id).toBe(false);
      expect(e.agentObligations.filter((o) => o.verified), e.id).toEqual([]);
    }
  });
});

describe("round-2 refuter fixes are applied", () => {
  it("uses the Commission's published EUDAMED day and keeps safety and notice qualifications", () => {
    const entry = getRegisterEntry("eu-mdr-ivdr")!;
    const date = keyDate(entry.id, "eudamedModulesMandatory")!;
    expect(date).toMatchObject({
      date: "2026-05-28", verified: true,
      url: expect.stringMatching(/^https:\/\/health\.ec\.europa\.eu\/latest-updates\/eudamed-/),
      retrievedAt: "2026-12-15"
    });
    expect(entry.sources.some(source => source.url === date.url && source.fetched)).toBe(true);
    expect(date.event).toMatch(/market surveillance/i);
    const notice = entry.agentObligations.find(o => o.ref.includes("10a"))!.summary;
    expect(notice).toMatch(/serious harm/i);
    expect(notice).toMatch(/exceptional circumstances/i);
    const risk = entry.agentObligations.find(o => o.ref === "AI Act Art. 6(1) link")!.summary;
    expect(risk).toMatch(/third-party conformity assessment/i);
    expect(risk).toMatch(/health and safety/i);
  });

  it("distinguishes Ohio's model policy from the local policy that schools must adopt", () => {
    const entry = getRegisterEntry("us-oh-orc-3301-24")!;
    expect(entry.keyDates).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: "2025-12-31", verified: true }),
      expect.objectContaining({ date: "2026-07-01", verified: true })
    ]));
    expect(entry.agentObligations[0]).toMatchObject({ verified: true, summary: expect.stringMatching(/may adopt/i) });
    expect(entry.openQuestions).toEqual([]);
  });

  it("EHDS entered into force 2025-03-25 (OJ Art. 105 + Cellar)", () => {
    expect(keyDate("eu-ehds", "entryIntoForce")).toMatchObject({ date: "2025-03-25", verified: true });
  });

  it("uses the published Article 54 correction to resolve the contested machinery date", () => {
    expect(keyDate("eu-machinery", "application")).toMatchObject({
      date: "2027-01-20", verified: true,
      url: "https://eur-lex.europa.eu/legal-content/EN/TXT/PDF/?uri=CELEX%3A32023R1230R%2801%29",
      basis: expect.stringMatching(/point 10.+Article 54, second paragraph/)
    });
  });

  it("CMS-0057-F decision-timeframe duties carry the 2026-01-01 day, not a bare year", () => {
    expect(keyDate("us-cms-0057-f", "2026-impacted-payers-must-giv")?.date).toBe("2026-01-01");
  });

  it("retrieval observations are flagged so the calendar can skip them", () => {
    const observed = entries.flatMap((e) => e.keyDates.filter((k) => k.observation).map((k) => e.id));
    expect(observed.sort()).toEqual(["intl-iso-22301", "intl-iso-iec-25012", "us-bsa-sar", "us-ed-ai-resources-2024", "us-eeoc-ai-ta", "us-fda-ai-dsf-draft", "us-glba-safeguards", "us-hipaa-rules", "us-qmsr", "us-reg-e"]);
  });

  it("the withdrawn AI Liability Directive proposal is not presented as in force", () => {
    expect(getRegisterEntry("eu-ai-liability-directive")).toMatchObject({ status: "superseded", taskStatus: "withdrawn" });
  });

  it("keeps the S5-verified facts the EU batch had dropped", () => {
    const refs = (id: string) => getRegisterEntry(id)?.agentObligations.filter((o) => o.verified).map((o) => o.ref);
    expect(refs("eu-ai-act")).toEqual(expect.arrayContaining(["Art. 111(3)", "Art. 111(4)"]));
    expect(refs("eu-mdr-ivdr")).toContain("AI Act Art. 6(1) link");
    expect(keyDate("eu-mdr-ivdr", "mdrApplication")).toMatchObject({ date: "2021-05-26", verified: true });
  });

  it("separates the two Singapore frameworks and distinguishes publication from a US grant priority taking effect", () => {
    const sg = getRegisterEntry("sg-mgf-genai-agentic")!;
    expect(sg.bindingForce).toBe("voluntary");
    expect(sg.keyDates).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: "2024-05-30", verified: true, url: expect.stringContaining("www.pmo.gov.sg/") }),
      expect.objectContaining({ date: "2026-01-22", verified: true, url: expect.stringContaining("www.mddi.gov.sg/") })
    ]));
    expect(sg.agentObligations.some(o => /human approval/i.test(o.summary))).toBe(true);
    const education = getRegisterEntry("us-ed-ai-guidance-2025")!;
    expect(education.keyDates.map(row => row.date)).toEqual(expect.arrayContaining(["2026-04-13", "2026-05-13"]));
    expect(education.agentObligations[1]).toMatchObject({ verified: true, summary: expect.stringMatching(/applicable/i) });
    expect(education.agentObligations[2]?.summary).toMatch(/competition/i);
  });

  it("checks who must act and when for employment, therapy, school records and AI disclosures", () => {
    const get = (id: string) => getRegisterEntry(id)!;
    const il = get("us-il-hb3773");
    expect(il.keyDates[0]).toMatchObject({ verified: true, date: "2026-01-01" });
    expect(il.agentObligations[1]?.summary).toMatch(/notify employees/i);
    const therapy = get("us-il-pa-104-0054");
    expect(therapy.keyDates[0]).toMatchObject({ verified: true, date: "2025-08-01" });
    expect(therapy.agentObligations[1]?.summary).toMatch(/recorded or transcribed.+written notice.+consent/);
    const school = get("us-ny-edlaw-2d");
    expect(school.keyDates.map(d => d.date)).toEqual(["2020-01-13", "2020-01-29"]);
    expect(school.agentObligations[0]?.summary).toContain("subcontractors");
    expect(school.agentObligations[1]?.summary).toMatch(/encrypt/i);
    const utah = get("us-ut-ai-policy-act");
    expect(utah.keyDates.map(d => d.date)).toEqual(["2024-05-01", "2025-05-07", "2027-07-01"]);
    expect(utah.keyDates[2]?.event).toMatch(/Chapter 72.*Chapter 77/);
    expect(utah.agentObligations[0]?.summary).toMatch(/clearly asks/);
    expect(utah.agentObligations[1]?.summary).toMatch(/high-risk AI interaction/);
  });

  it("keeps California operative dates, reporting deadlines and developer scopes distinct", () => {
    for (const [id, date] of [
      ["us-ca-ab3030", "2025-01-01"], ["us-ca-sb1120", "2025-01-01"], ["us-ca-ab489", "2026-01-01"],
      ["us-ca-sb243", "2026-01-01"], ["us-ca-sb53", "2026-01-01"]
    ] as const) {
      const entry = getRegisterEntry(id)!;
      expect(entry.keyDates).toEqual(expect.arrayContaining([expect.objectContaining({ date, verified: true })]));
    }
    expect(getRegisterEntry("us-ca-ab489")!.agentObligations[0]?.ref).toContain("4999.9");
    expect(getRegisterEntry("us-ca-sb1120")!.agentObligations[1]?.summary).toMatch(/medical necessity/);
    const companion = getRegisterEntry("us-ca-sb243")!;
    expect(companion.keyDates.find(d => d.date === "2027-07-01")?.event).toMatch(/annual reporting/);
    expect(companion.agentObligations[2]?.summary).toMatch(/Exclude user identifiers/);
    const frontier = getRegisterEntry("us-ca-sb53")!;
    expect(frontier.agentObligations[0]?.summary).toMatch(/frontier developers.*before or at deployment/);
    expect(frontier.agentObligations[1]?.summary).toMatch(/affiliates.*500 million/);
    expect(frontier.agentObligations[2]?.summary).toMatch(/15 days.*24-hour.*appropriate authority/);
  });

  it("keeps the machinery correction, the fisheries transition and the transfer amendment distinct", () => {
    const machinery = getRegisterEntry("eu-machinery")!;
    expect(machinery.keyDates[1]).toMatchObject({ date: "2027-01-20", verified: true, basis: expect.stringMatching(/Corrigendum.+point 10/) });
    expect(machinery.keyDates[2]).toMatchObject({ date: "2028-08-02", verified: true, event: expect.stringMatching(/by this date/) });
    const fish = getRegisterEntry("eu-iuu")!;
    expect(fish.keyDates[2]).toMatchObject({ date: "2028-01-10", event: expect.stringMatching(/before 10 January 2026.+Electronic submission still applies/) });
    expect(fish.agentObligations[0]?.basis).toMatch(/Article 16\(1\)/);
    const transfers = getRegisterEntry("eu-tfr")!;
    expect(transfers.keyDates[1]).toMatchObject({ date: "2027-07-10", event: expect.stringMatching(/partial repeal.+Article 38/) });
    expect(transfers.agentObligations.map(o => o.ref)).toEqual(["Art. 4", "Art. 14"]);
    expect(transfers.agentObligations[1]?.summary).toMatch(/originator and beneficiary/);
    const expectations = getRegisterEntry("eu-esma-ai-statement")!;
    expect(expectations.agentObligations[0]).toMatchObject({ verified: true, summary: expect.stringMatching(/ESMA expects.+retail/) });
  });

  it("keeps non-binding guidance and draft scope distinct from binding rules", () => {
    const get = (id: string) => getRegisterEntry(id)!;
    const guidance = get("eu-ai-act-guidelines-prohibited-definition");
    expect(guidance.agentObligations.every(o => o.verified && o.summary.includes("non-binding"))).toBe(true);
    const transparency = get("eu-ai-act-art50-guidance");
    expect(transparency.keyDates[2]).toMatchObject({ date: "2026-07-20", verified: true, url: expect.stringContaining("guidelines-transparency") });
    expect(transparency.keyDates[4]?.event).toMatch(/50\(2\).+placed on the market before 2 August 2026/);
    expect(transparency.agentObligations.map(o => o.ref)).toEqual(["Art. 50(1)", "Art. 50(2)", "Art. 50(4)"]);
    expect(get("eu-mdcg-2025-6-aib-2025-1").agentObligations[0]?.summary).toMatch(/device or a safety component.+notified body/);
    const gmp = get("eu-eudralex-gmp-annex11-22");
    expect(gmp.agentObligations[0]?.summary).toMatch(/Assess the need for audit trails/);
    expect(gmp.agentObligations[1]).toMatchObject({ ref: "Draft Annex 22", summary: expect.stringMatching(/advises against generative AI/) });
    expect(get("eu-eqf-ila-recommendations").agentObligations[0]?.summary).toMatch(/recommends that Member States/);
  });

  it("distinguishes the Green Claims proposal and preserves the scope of the wallet clocks", () => {
    const claims = getRegisterEntry("eu-ecgt-green-claims")!;
    expect(claims.keyDates[3]?.event).toMatch(/intention to withdraw the separate.+proposal/);
    expect(claims.agentObligations[0]?.summary).toMatch(/relevant to a generic claim/);
    const wallet = getRegisterEntry("eu-eidas2")!;
    expect(wallet.keyDates.slice(3).map(d => d.date)).toEqual(["2026-12-24", "2027-12-24"]);
    expect(wallet.keyDates[3]).toMatchObject({ verified: true, url: expect.stringContaining("52026SC0156") });
    expect(wallet.keyDates[4]).toMatchObject({ verified: false, event: expect.stringMatching(/Calculated/) });
    expect(wallet.verified).toBe(false);
    for (const law of ["eu-machinery", "eu-iuu", "eu-ecgt-green-claims", "eu-eidas2"]) {
      expect(getRegisterEntry(law)!.keyDates[0]?.url).toContain("/ALL/?uri=");
    }
    expect(wallet.agentObligations[2]?.summary).toMatch(/contractual.+voluntarily.+small enterprises are excluded/);
  });

  it("rejects aiverifyfoundation.sg as a source host", () => {
    expect(REGULATORY_REGISTER.policy.officialHosts).not.toContain("aiverifyfoundation.sg");
  });
});

describe("currency script guards the merged register", () => {
  it("fails on a duplicated entry id", () => {
    const copy = structuredClone(REGULATORY_REGISTER);
    copy.entries.push(structuredClone(copy.entries[0]!));
    expect(checkRegulatoryCurrency(copy, { asOf: "2026-10-04" }).errors).toContain(`duplicate entry id ${copy.entries[0]!.id}`);
  });
});

describe("program-record references are labels, not repository paths", () => {
  it("cites program records as program-records/2026-10-03/<path> and says they are held outside the repository", () => {
    const raw = readFileSync("src/compliance/regulatory/register.json", "utf8");
    expect(raw).not.toContain("AMC_OS/");
    expect(raw).toContain("program-records/2026-10-03/research/");
    expect(REGULATORY_REGISTER.policy.note).toContain("held outside the repository");
    expect(readFileSync("docs/COMPLIANCE_FRAMEWORKS.md", "utf8")).toContain("held outside the repository");
  });
});
