import { expect, it, vi } from "vitest";
import { REGULATORY_REGISTER } from "../../src/compliance/regulatory/index.js";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { packGuidance } from "../../src/a4/packGuidance.js";
import { esc, referenceLink } from "../../src/console/assets/a4Html.js";
import { handoff, review } from "../../src/console/assets/a4TrialView.js";
import { reviewSheet } from "../../src/console/assets/a4Sources.js";

const date = "2026-12-15", starters = industryStarters();
const directory = packGuidance(starters, undefined, Date.parse(date));
const health = starters.find(row => row.id === "digital-health-record")!;

it("has a plain reviewer question for every source entry without copying project data or internal notes", () => {
  expect(directory.length).toBe(REGULATORY_REGISTER.entries.length);
  expect(new Set(directory.map(item => item.reviewQuestion)).size).toBe(directory.length);
  for (const row of directory) {
    expect(row.reviewQuestion, row.id).toMatch(/^[A-Z][^\n;:]{18,149}\?$/);
    expect(row).not.toHaveProperty("openQuestions");
    expect(row).not.toHaveProperty("agentObligations");
    const html = reviewSheet(health, [row], row.jurisdiction, date);
    expect(html).toContain("Ask your reviewer");
    expect(html).toContain(esc(row.reviewQuestion));
    expect(html).not.toMatch(/program-records|root ruling/i);
  }
  const india = directory.find(item => item.id === "in-dpdp")!;
  const copy = reviewSheet(health, [india], "IN", date);
  expect(copy).toContain("Needs review");
  expect(copy).toContain("Which personal details");
  const tx = directory.find(item => item.id === "us-tx-sb1188")!;
  expect(tx.reviewQuestion).toMatch(/clinician.*review/i);
  const unsafe = '<script>ask("reviewer")</script>';
  const saved = reviewSheet(health, [{ ...tx, reviewQuestion: unsafe }], "US-TX", date);
  expect(saved).toContain(esc(unsafe));
  expect(saved).not.toContain(unsafe);
});


it("builds an unsigned review for each pack with the supplied example, limits and only linked source titles", () => {
  expect(starters).toHaveLength(41);
  const questions = new Set<string>();
  for (const pack of starters) {
    const html = reviewSheet(pack, directory, "", date);
    for (const literal of [date, pack.name, pack.id, pack.version ?? "Version unavailable", pack.digest, pack.task, pack.never, pack.check])
      expect(html).toContain(esc(literal));
    const linked = directory.filter(row => row.packIds.includes(pack.id));
    const ids = [...html.matchAll(/data-entry="([^"]+)"/g)].map(item => item[1]);
    expect(ids.sort()).toEqual(linked.map(row => row.id).sort());
    const question = html.match(/data-station-question>([^<]+)<\/strong>/)?.[1];
    expect(question).toBeTruthy();
    questions.add(question!);
    expect(html).toContain("Unsigned worksheet");
    expect(html).toContain("Ask a qualified reviewer");
    expect(html).toContain("Who can stop the agent");
    expect(html).not.toMatch(/<(?:script|form|object|img|iframe|link)\b/i);
  }
  expect(questions.size).toBe(7);
});

it("keeps wider location research distinct and reports gaps even for a checked entry", () => {
  const india = reviewSheet(health, directory, "IN", date);
  expect(india).toContain("India");
  expect(india).toContain("No direct pack link");
  expect(india).toContain("Wider register");
  expect(india).toContain("Digital Personal Data Protection");
  expect(india).not.toContain('data-entry="eu-ai-act"');
  const base = directory.find(item => item.id === "eu-ai-act")!;
  const unavailable = { ...base, verified: true, sources: [{ ...base.sources[0]!, fetched: false }] };
  const flagged = reviewSheet(health, [unavailable], "", date);
  expect(flagged).toContain("Source unavailable");
  expect(flagged).not.toContain("Listed facts checked");
  const aged = reviewSheet(health, [{ ...unavailable, stale: true, verified: false }], "", date);
  for (const flag of ["Review overdue", "Needs review", "Source unavailable"]) expect(aged).toContain(flag);
  expect(reviewSheet(health, [], "", date)).toContain("No titles found");
});

it("keeps the missing-source warning when a second link is safe", () => {
  const entry = structuredClone(REGULATORY_REGISTER.entries.find(row => row.id === "eu-ai-act")!);
  const known = { ...entry.sources[0]!, fetched: true };
  entry.sources = [known, { ...known, url: "https://invalid.example" }];
  const items = packGuidance(starters, [entry], Date.parse(entry.lastReviewed));
  expect(items[0]!.sources).toHaveLength(1);
  const page = reviewSheet(health, items, "", entry.lastReviewed);
  expect(page).toContain("Source unavailable");
  expect(page).not.toContain("invalid.example");
});

it("checks the review deadline again when a sheet is saved from a tab left open overnight", () => {
  const entry = REGULATORY_REGISTER.entries.find(row => row.id === "eu-ai-act")!;
  const end = Date.parse(entry.lastReviewed) + 86_400_000 * REGULATORY_REGISTER.policy.reviewWindowDays;
  const items = packGuidance(starters, [entry], end);
  expect(items[0]!.stale).toBe(false);
  const day = (n: number) => new Date(end + n * 86_400_000).toISOString().slice(0, 10);
  expect(reviewSheet(health, items, "", day(0))).not.toContain("Review overdue");
  expect(reviewSheet(health, items, "", day(1))).toContain("Review overdue");
});

it("uses inert text and direct HTTPS links in the local file", () => {
  const item = directory.find(row => row.id === "us-tx-sb1188")!;
  const marker = '<script>alert(1)</script>';
  const source = item.sources[0]!;
  const html = reviewSheet({ ...health, name: marker }, [{
    ...item, instrument: marker, sources: [{ ...source, title: marker }, ...[
      "javascript:void(0)", "http://" + source.host, "https://bad.example/", "https://user@" + source.host
    ].map(url => ({ ...source, url }))]
  }], "US-TX", date);
  expect(html).not.toContain(marker);
  expect(html).toContain(esc(marker));
  expect([...html.matchAll(/href="([^"]+)"/g)].map(m => m[1])).toEqual([esc(source.url)]);
  expect(html).toContain('referrerpolicy="no-referrer"');
  expect(html).toContain("default-src 'none'");
  expect(html).toContain("form-action 'none'");
  expect(html).toContain("@media print");
});

it("a Windows owner can copy provider prices and both editions in a catalog review", async () => {
  const previous = { controlId: "Example", citationKey: "A", url: "https://example.org/earlier", edition: "Earlier" };
  const updated = { ...previous, url: "https://example.org/new", edition: "New" };
  const root = { innerHTML: "", querySelector: () => ({ querySelectorAll: () => [] }) };
  vi.stubGlobal("navigator", { userAgent: "AMCStudio/1 AMCWindows/1" });
  vi.doMock("../../src/console/assets/a4Send.js", () => ({ API: "/api/v1/a4", root, notice: null }));
  vi.doMock("../../src/console/assets/api.js", () => ({
    apiNativeRequest: async () => ({ status: "NEW", required: 2, requirementCount: 1, changedControls: [], sourceChanges: [{ previous, updated }] })
  }));
  try {
    const { showCatalogReview } = await import("../../src/console/assets/a4CatalogRefresh.js");
    await showCatalogReview();
    expect(root.innerHTML).toContain('value="https://example.org/earlier"');
    expect(root.innerHTML).toContain('value="https://example.org/new"');
    expect.soft(root.innerHTML).not.toMatch(/new tab|target="_blank"/);
    const copy = review({ projectId: "example" }, { provider: "anthropic", connection: "key", prompt: "An example",
      systemPrompt: "Enter a sentence", model: "example", pricing: { status: "listed", source: "https://example.org/prices",
        rates: [{ inputPer1kTokens: 1, outputPer1kTokens: 2 }] } }, undefined);
    expect.soft(copy).toContain('value="https://example.org/prices"');
    expect.soft(copy).not.toContain('href="https://example.org/prices"');
  } finally {
    vi.doUnmock("../../src/console/assets/a4Send.js");
    vi.doUnmock("../../src/console/assets/api.js");
    vi.unstubAllGlobals();
  }
});

it("Windows lets the owner copy a publisher address and open a chat app by hand", () => {
  const url = "https://example.org/source?ref=abc&lang=en";
  vi.stubGlobal("navigator", { userAgent: "AMCStudio/1 AMCWindows/1" });
  try {
    const prompt = handoff(undefined, "Fictional note.", undefined);
    expect(prompt).toContain("Copy prompt");
    expect(prompt).toContain("Open your Claude or ChatGPT app");
    expect(prompt).not.toContain('target="_blank"');
    const link = referenceLink("Title <one>", url);
    expect(link).toContain("Title &lt;one&gt;");
    expect(link).toContain("readonly");
    expect(link).toContain(`value="${esc(url)}"`);
    expect(link).not.toContain("<a ");
    const sheet = reviewSheet(health, directory, "", date);
    expect(sheet).toContain('<a href="https:');
    expect(sheet).not.toContain("<input");
  } finally {
    vi.unstubAllGlobals();
  }
  expect(referenceLink("Source", url)).toContain(`href="${esc(url)}"`);
});
