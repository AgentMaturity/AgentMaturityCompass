import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const source = read("src/console/assets/app.js");
const guide = read("docs/CONSOLE.md");

test.each([
  ["Passes", "revocation list signature", "revocationSignatureValid", "expiry, revoke"],
  ["Drift", "run a drift check", "driftCheck", "freeze lift flow"],
  ["Tools (ToolHub)", "pending intents", "/toolhub/pending-intents", "receipt verify actions"],
  ["Budgets", "JSON configuration", "budgetsDraft", "usage vs limits"]
])("%s describes the available console action", (page, current, feature, stale) => {
  const row = guide.split("\n").find(line => line.startsWith("- **" + page + "**"));
  expect(source).toContain(feature);
  expect(row).toContain(current);
  expect(guide).not.toContain(stale);
});

test("review dates are scoped, and the statement names the looks and the checks that the website has", () => {
  const statement = read("website/accessibility.html");
  const last = statement.match(/Last reviewed: (\d{4}-\d\d-\d\d)/)?.[1];
  expect(last).toBeTruthy();
  expect(read("docs/ACCESSIBILITY.md")).toContain("separate review on " + last);
  // The page carries the choice that it describes, and the browser suite makes the check that it names.
  expect(statement).toContain('<option value="light">Light</option>');
  expect(statement).toContain("Each page of the website has a dark and a light look. It follows your device until you choose one at the top.");
  expect(read("tests/e2e/accessibility.spec.ts")).toContain("every page can be read in ");
  expect(statement).toContain("On every page it checks the contrast of the words in both looks.");
  expect(statement).not.toMatch(/uses a dark theme|dark only|Lite page/);
});

test("the Python guide, guide menu and bare invocation avoid superseded claims", () => {
  expect(read("platform/README.md")).not.toMatch(/158 .{0,90}modules/);
  expect(read("website/docs/docs.js").split("const INTERNAL_DOCS")[0]).not.toContain("REAL_PEOPLE_COUNCIL");
  expect(read("src/repl/replCli.ts")).not.toContain("wire bare");
  expect(read("src/cli.ts")).toContain("frontDoor");
});
// One short guide entry per view. The mandatory check links claims to concrete page names.
// The opt-in check reads each label from that view in an empty, authenticated local Studio.
const views: [string, string, ...string[]][] = [
  ["home", "Home", "See an agent at work", "Check my agent", "Workspace setup and score"],
  ["example", "North Clinic, an example", "Let it go on", "Remove the example"],
  ["chat", "Chat", "What do you need?", "Plan my week"],
  ["a4", "Build an agent", "Choose who approves actions", "Save these approval rules"],
  ["native-tasks", "Run a task", "What do you need?", "Task settings", "Check setup", "Choose folder access and limits"],
  ["agent", "My agent", "Run the full score", "All agents"],
  ["integrations", "Connections", "Programs AMC can watch", "Messages to people"],
  ["connect", "Connect something", "What do you want to connect?", "An AI"],
  ["equalizer", "Target levels", "What the sliders change", "Save target levels"],
  ["governor", "Governor", "What the agent may do here", "Show the reasons"],
  ["toolhub", "Tools (ToolHub)", "Tools this agent can use", "Actions waiting for a decision"],
  ["approvals", "Approvals", "For you", "You asked", "Decided", "Search and filter", "See what you decided"],
  ["evidence", "Evidence", "Make a case file", "How strong is a record?", "Look closer at one agent", "Agent sessions"],
  ["industrypacks", "Industry Packs", "Pick your field", "Open"],
  ["runtime", "Live runs", "What is running now", "Agent sessions"],
  ["about-you", "About you", "Who may read it", "See it as an AI gets it"],
  ["schedules", "Schedules", "Plan a question"],
  ["skills", "Skills", "Write one", "Bring some from another assistant"],
  ["bring", "Bring your things", "Claude Code and Codex", "Paste what any assistant knows about you"],
  ["profile", "Your profile", "How you sign in", "End it"],
  ["ai-rules", "What an AI may do", "Switch off"],
  ["house-rules", "House rules", "See rule sets", "See who decides what"],
  ["toolbox", "All tools", "First match", "All parts"],
  ["users", "People and roles", "Invite someone", "Add", "Change role", "Take out"],
  ["settings#computer", "Settings", "What I changed", "Check this AMC", "Records and copies"],
  ["leases", "Passes", "Review access", "End this pass"],
  ["budgets", "Budgets", "Edit as JSON", "Apply budgets"],
  ["drift", "Drift", "Check for drift now", "Review local rules", "Sign and save local rules"],
  ["benchmarks", "Benchmarks", "Results saved here", "Results from elsewhere", "Ask to publish"],
  ["transparency", "Transparency log", "Fingerprint of the whole log", "Latest 100 entries"],
  ["policypacks", "Policy packs", "Describe", "Diff", "Apply"],
  ["leaves", "What leaves this computer", "What went out"],
  ["trust", "Keys for signing", "The keys"],
  ["login", "Sign in", "Welcome back.", "More ways to sign in"]
];
const help = ["Guide to this page", "How AMC works", "Keyboard shortcuts", "Words in AMC", "What is new", "Try an example"];
const otherPages = [["leaves", "What leaves this computer", "What went out"], ["trust", "Keys for signing", "public half"]] as const;
const rows = guide.split("## Main Views")[1]!.split("## Role restrictions")[0]!.split("\n").filter(line => line.startsWith("- "));

test("the console guide lists each main view once", () => {
  expect(rows).toHaveLength(views.length + 1);
  for (const [route, title, label] of otherPages) {
    expect(read(`src/console/pages/${route}.html`)).toContain(`<title>${title} · AMC</title>`);
    expect(rows.filter(row => row.startsWith(`- **${title}**`))).toEqual([expect.stringContaining(label)]);
  }
  const entry = rows.filter(row => row.startsWith("- **Help**"));
  expect(entry).toHaveLength(1);
  for (const label of help) {
    expect(entry[0]).toContain(label);
    expect(read("src/console/assets/look/help.js")).toContain(label);
  }
  expect(new Set(views.map(([route]) => route)).size).toBe(views.length);
});

test.each(views)("%s has an entry with the controls for %s", (route, name, ...controls) => {
  const row = rows.filter(line => line.startsWith("- **" + name + "**"));
  expect(row, route).toHaveLength(1);
  for (const label of controls) expect(row[0], route).toContain(`**${label}**`);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the console guide names the controls that Studio actually offers", async () => {
  const { withStudio } = await import("./console/withStudio.js");
  await withStudio(async (page, base) => {
    for (const [route, name, ...controls] of views) {
      if (route === "login") await page.context().clearCookies();
      const response = await page.goto(base + "/console/" + route);
      expect(response?.ok(), route).toBe(true);
      if (route === "native-tasks") await page.waitForURL(/\/chat\?chat=new&folder=1$/);
      const main = page.locator("main").first();
      // A page of the new look says its name in the window. Its headline is a question or a result.
      if (await page.locator("body[data-look=new]").count()) expect(await page.title(), route).toBe((route === "native-tasks" ? "Chat" : name) + " · AMC");
      else await main.getByRole("heading", { name, exact: true }).first().waitFor({ state: "attached" });
      const labels = main.locator("h1,h2,h3,summary,legend,button,a");
      // Wait for each control, even inside closed sections. Some pages keep reading from Studio after their controls appear.
      for (const label of controls) {
        if (route === "drift" && label === "Sign and save local rules") {
          await page.getByRole("button", { name: "Review local rules" }).click();
        }
        await expect.poll(async () => {
          const words = await labels.allTextContents();
          return words.some(text => text.trim().replace(/\s+/g, " ").startsWith(label));
        }, { message: route + " needs " + label, timeout: 12_000 }).toBe(true);
      }
      if (route === "drift") {
        await page.locator("[data-cancel-drift]").click();
        const request = page.waitForResponse(res => res.request().method() === "POST" && res.url().endsWith("/agents/default/drift/check"));
        await page.locator("#driftCheck").click();
        const checked = await request;
        expect(checked.status()).toBe(200);
        expect(await checked.json()).toMatchObject({ triggered: false, previousRunId: null, currentRunId: null });
        const out = page.locator("#driftOut");
        await expect.poll(() => out.innerText()).toContain("Two full scores are needed");
        expect(await out.innerText()).not.toContain("No drift");
        await out.getByRole("link", { name: "Open My agent" }).click();
        expect(new URL(page.url()).searchParams.get("agent")).toBe("default");
        await page.locator("#agentRunScore").waitFor({ state: "visible" });
      }
    }
  });
}, 250_000);
