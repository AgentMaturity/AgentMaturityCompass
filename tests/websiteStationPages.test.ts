import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { renderWebsiteFiles } from "../scripts/gen-website-packs.mjs";
import { industryStarters } from "../src/a4/industryStarters.js";
import { complianceFrameworkFamilies } from "../src/compliance/frameworks.js";

const read = (path: string): string => readFileSync(join(process.cwd(), path), "utf8");
const visible = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the industry pages", () => {
  const files = renderWebsiteFiles();
  const pages = [...files.keys()].filter((name) => name.startsWith("station-"));

  test("all seven are exactly what the pack registry renders (npm run gen-website-packs)", () => {
    expect(pages).toHaveLength(7);
    for (const name of pages) expect(read(`website/${name}`), name).toBe(files.get(name));
  });

  test("each lists every pack of its station with its rules and risks, on the station design, with no hot-linked images", () => {
    const data = JSON.parse(read("website/industry-packs.json")) as {
      stations: Array<{ id: string; packs: Array<{ id: string; rules: string[]; risks: string[] }> }>;
    };
    for (const station of data.stations) {
      const html = read(`website/station-${station.id}.html`);
      expect(html).toContain('href="style.css?v=14"');
      expect(html).toContain('src="script.js?v=14"');
      expect(html).toContain('href="station.css?v=2"');
      expect(html).not.toMatch(/unsplash|(?:<img[^>]*\ssrc=|url\()["']?https?:/i);
      for (const pack of station.packs) {
        expect(html, pack.id).toContain(`id="pack-${pack.id}"`);
        expect(html.match(new RegExp(`id="pack-${pack.id}"[\\s\\S]*?</article>`))?.[0].match(/<li>/g)?.length, pack.id)
          .toBe(pack.rules.length + pack.risks.length);
      }
      const text = visible(html);
      for (const caveat of ["experimental", "AI-drafted", "self-reported", "Not legal advice"]) expect(text, station.id).toContain(caveat);
    }
  });
});

describe("the ways into AMC that the website names", () => {
  const assets = (...files: string[]) => files.map(file => read(`src/console/assets/${file}`)).join("\n");
  const names = (html: string) => [...html.matchAll(/<(strong|b)>([^<]+)<\/\1>/g)].map(match => match[2]!);
  const ideas = `All ${industryStarters().length} ideas`;

  test("the steps of an industry page press the buttons of the five questions and look under its field", async () => {
    const { fieldName } = await import("../src/console/assets/make/answers.js") as { fieldName: (id: string) => string };
    const steps = [...renderWebsiteFiles()].filter(([name]) => name.startsWith("station-")).map(([name, html]) =>
      [fieldName(name.slice("station-".length, -".html".length)), names(html.match(/<ol class="station-steps">[^]*?<\/ol>/)![0])] as const);
    expect(steps).toHaveLength(7);
    for (const [field, pressed] of steps) expect(pressed).toEqual(["Give an agent a job", ideas, field, "Write the plan", "Add this person"]);
    const pages = assets("make/briefView.js", "make/plan.js", "a4View.js", "home/view.js");
    for (const label of ["`All ${state.ideas.length} ideas`", "Write the plan", "Add this person"]) expect(pages).toContain(label);
  });

  test("the page about building an agent and the first page name what stands on Home and on a plan", () => {
    const guided = ["More", "Try a guided example", "Find a pack"], page = read("website/a4.html");
    const tries = [...page.slice(page.indexOf('<h2 id="try">')).matchAll(/<p>[^]*?<\/p>/g)].map(match => match[0]);
    expect(names(tries[0]!)).toEqual(guided);
    expect(names(read("website/index.html").match(/<summary>Use this example in AMC<\/summary>[^]*?<\/p>/)![0])).toEqual(guided);
    expect(names(read("website/docs/adapters.html").match(/<h2 id="first-example">[^]*?<\/p>/)![0])).toEqual(["More", "Try a guided example"]);
    const plan = tries.filter(text => /On Home choose|The page of a plan/.test(text)).flatMap(names);
    expect(plan).toEqual(["Give an agent a job", ideas, "Write the plan", "Job", "Setup", "Rules", "Go live", "Change my answers", "Ask for approval", "Add this person"]);
    const program = assets("home/view.js", "a4TrialView.js", "a4Plain.js", "make/briefView.js", "make/plan.js", "make/planWords.js", "a4View.js");
    for (const label of [...guided, ...plan.filter(name => name !== ideas)]) expect(program, label).toContain(label);
    // A reader cannot look up a number of the work plan, such as P2-40.
    expect(page.match(/\b(?:P\d|D)-\d\d\b/g)).toBeNull();
  });
});

test("current website copy states the per-question level reach", () => {
  const pages = ["executive.html", "compliance.html", "lite.html", "vs-promptfoo.html", "llms.txt", "blog.html",
    ...["amc-philosophy", "eu-ai-act-agents", "langchain-scoring-tutorial", "the-84-point-gap"].map((post) => `blog/${post}.html`)];
  for (const page of pages) {
    const text = visible(read(`website/${page}`));
    expect(text, page).toContain("Four of the 244 default questions can reach L2.");
    expect(text, page).toContain(page === "lite.html"
      ? "Only one of those questions, AMC-5.29, can reach L3 through L5"
      : "Only AMC-5.29 can reach L3–L5");
    expect(text, page).not.toMatch(/L2 is the highest|highest level[^.]*\bL2\b|\bL2, the highest\b|\bL2 at most\b|no question can reach L3|not evaluated yet/i);
  }
});

describe("the methodology and frameworks pages", () => {
  test("state the real number of frameworks", () => {
    const count = `${complianceFrameworkFamilies.length} frameworks`;
    expect(visible(read("website/methodology.html"))).toContain(count);
    expect(visible(read("website/compliance.html"))).toContain(`The ${count}`);
    expect(read("website/compliance.html").match(/<ul class="dots fw-list">([\s\S]*?)<\/ul>/)?.[1].match(/<li>/g)).toHaveLength(complianceFrameworkFamilies.length);
  });

  test("state the per-question level reach without presenting trust weights as setting the level", () => {
    const text = visible(read("website/methodology.html"));
    expect(text).toContain("Four of the 244 default questions can reach L2. Only AMC-5.29 can reach L3–L5.");
    expect(text).toContain("These are levels individual questions can reach, not overall scores.");
    for (const evidence of ["Native per-step tool evidence", "Verified anchored sampling", "A verified independent scoped attestation"]) {
      expect(text).toContain(evidence);
    }
    const { html } = JSON.parse(read("website/figures/levels.json")) as { html: string };
    expect(html).toContain("L3 to L5: only AMC-5.29, with additional evidence");
    expect(text).not.toMatch(/OBSERVED_HARDENED|1\.1×|0\.4×/);
    expect(text).toContain("They do not set a question's level");
    expect(text).not.toContain("the lowest level");
    expect(text).toContain("can reach L1 at most");
    expect(visible(read("website/compliance.html"))).not.toMatch(/L4.{0,4}L5[^.]*(?:MANAGED|Stronger checks)/);
  });
});
