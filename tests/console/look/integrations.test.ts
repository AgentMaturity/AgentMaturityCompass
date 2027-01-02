import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { answer, review } from "./connectionsStandIn.js";
import { clinic } from "./clinic.js";
import { keyStore } from "./keyStandIn.js";

test("the messages fixture keeps the channel choice and the closed places flag", () => {
  expect(answer("/integrations/status","GET")).toMatchObject({body:{placesOpen:false,status:{channels:[{id:"ops"}]}}});
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Connections", { timeout: BUSY_MAC }, () => {
  for (const colorScheme of ["dark","light"] as const) test("a key, one destination and a sign-out · " + colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers, trouble }) => {
        await page.goto(base + "/integrations");
        await page.locator(".l-programs").getByText("Not watched").waitFor();
        for (const width of [1920,1440,1366,1024,720]) {
          await page.setViewportSize({ width, height: 768 });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        await page.locator(".l-plug").filter({ hasText: "Anthropic" }).click();
        await page.getByRole("button", { name: "Test the key" }).click();
        await page.locator("#main").getByText("Anthropic accepts this key.").waitFor();
        await page.getByRole("link", { name: "Put them in order" }).click();
        await page.locator(".l-ais").waitFor();
        await page.getByText("Codex on this Mac").waitFor();
        expect(await page.locator(".l-page").innerText()).not.toContain("AMC could not read Codex");
        await page.goto(base + "/integrations?view=messages");
        const sent = page.waitForRequest(r => r.url().endsWith("/integrations/test"));
        await page.getByRole("button", { name: "Send a test message" }).click();
        expect((await sent).postDataJSON()).toEqual({ channelId: "ops" });
        await page.locator("#main").getByText(/AMC sent a test message/).waitFor();
        expect(trouble).toEqual([]);
        answers.me = null;
        await page.reload();
        await page.getByText(/signed out/i).first().waitFor();
        expect(await page.locator(".l-page").count()).toBe(0);
      }, { colorScheme }, { instead: answer, chat: clinic() });
    } finally { await browser.close(); }
  });

  test("a Teams address leaves the form only for the preview", async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({page, console:base})=>{
        const paper = review(), actions: string[] = [];
        await page.route("**/api/v1/a4/connections/channels", route=>{
          const req = route.request(), body = req.postDataJSON();
          expect(Boolean(req.headers()["x-amc-native-csrf"])).toBe(true);
          actions.push(body.action);
          if (body.action === "preview") {
            expect(Boolean(body.change.address)).toBe(true);
            expect(body.change.events).toEqual(["PROJECT_WAITING"]);
            expect(body.change.test).toBe(true);
          } else {
            expect(Object.keys(body).sort()).toEqual(["action","digest","reviewId"]);
            expect(body.reviewId).toBe(paper.reviewId);
          }
          return route.fulfill({json:{ok:true,data:body.action === "preview" ?
            {...paper,op:"add",id:"team",company:"Microsoft Teams",routedEvents:["PROJECT_WAITING"],test:true} :
            {id:"team",enabled:true,removed:false,routedEvents:["PROJECT_WAITING"],test:"accepted"}}});
        });
        await page.goto(base+"/integrations?view=messages");
        await page.locator("#teams-name").fill("team");
        expect(await page.locator(".l-address .btn").evaluate(button => getComputedStyle(button).whiteSpace)).toBe("nowrap");
        const address = page.locator("#teams-address");
        expect(await address.getAttribute("type")).toBe("password");
        await address.evaluate(el=>{
          (el as HTMLInputElement).value = "https://clinic.logic.azure.com/workflows/" + crypto.randomUUID() + "/triggers/manual/paths/invoke?sig=" + crypto.randomUUID();
        });
        await page.getByRole("button",{name:"Show",exact:true}).click();
        expect(await address.getAttribute("type")).toBe("text");
        expect(await page.locator('input[name="events"]:checked').count()).toBe(4);
        for (const key of ["APPROVAL_REQUEST_CREATED","WORKSPACE_STOPPED","AGENT_QUIET"]) {
          await page.locator("#event-"+key).uncheck();
        }
        await page.locator("#teams-test").check();
        await page.getByRole("button",{name:"Show me what changes"}).click();
        const clean = () => page.evaluate(()=> ![document.documentElement.outerHTML,location.href,JSON.stringify(sessionStorage),
          JSON.stringify(localStorage)].some(value=>value.includes("/workflows/") || value.includes("?sig=")));
        await page.getByText("clinic.logic.azure.com",{exact:true}).waitFor();
        expect(await clean()).toBe(true);
        expect(actions).toEqual(["preview"]);
        await page.getByRole("button",{name:"Save this channel"}).click();
        await page.locator("[data-result]").getByText("AMC saved team. The test went out. Look for it there.", { exact: true }).waitFor();
        expect(actions).toEqual(["preview","apply"]);
        expect(await clean()).toBe(true);
      }, {}, {instead:answer});
    } finally { await browser.close(); }
  });

  test("what is left at the company of a key stands there after one press", async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, trouble }) => {
        const asked: unknown[] = [];
        page.on("request", r => { if (r.url().endsWith("/connections/keys") && r.postDataJSON().action === "left") asked.push(r.postDataJSON()); });
        await page.goto(base + "/integrations?open=key:openrouter");
        const button = page.getByRole("button", { name: "What is left?" });
        await button.waitFor();
        expect(asked).toEqual([]);
        await button.click();
        await page.locator("#main").getByText("leaves $7.50 of $10.00").waitFor();
        expect(asked).toEqual([{ action: "left", provider: "openrouter" }]);
        expect(await page.getByRole("link", { name: "Open OpenRouter's page" }).getAttribute("href")).toBe("https://openrouter.ai/settings/credits");
        expect(trouble).toEqual([]);
      }, {}, { instead: answer, chat: clinic({ keys: keyStore({ saved: ["openrouter"] }) }) });
    } finally { await browser.close(); }
  });

  test("Studio opens the next connection", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/integrations");
    await page.locator(".l-top .btn.go").click();
    await page.waitForURL(/\/console\/connect(?:\?|$)/);
    await page.locator(".l-wall, #pop[open] .u-title").first().waitFor();
  }));
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("channel switches, pause and removal are separate reviews", async () => {
  const browser = await startBrowser();
  try {
    await withLook(browser,async ({page,console:base})=>{
      const calls: object[] = [];
      await page.route("**/api/v1/a4/connections/channels", route=>{
        const body = route.request().postDataJSON();
        calls.push(body);
        return route.fulfill({json:{ok:true,data:{...review(),op:body.change.op,id:"ops",company:"Microsoft Teams",test:false,routedEvents:[]}}});
      });
      await page.goto(base+"/integrations?open=channel:ops");
      await page.locator("[data-channel] summary").click();
      await page.getByRole("switch",{name:"A report closes for ops"}).click();
      await page.getByRole("button",{name:"Save this choice"}).waitFor();
      await page.getByRole("button",{name:"Go back"}).click();
      for (const label of ["Pause this channel","Remove this channel"]) {
        await page.getByRole("button",{name:label}).click();
        await page.getByRole("button",{name:"Go back"}).click();
      }
      expect(calls).toEqual([{action:"preview",change:{op:"event",id:"ops",event:"INCIDENT_CLOSED",on:false}},
        {action:"preview",change:{op:"disable",id:"ops"}},{action:"preview",change:{op:"remove",id:"ops"}}]);
    }, {}, {instead:answer});
  } finally { await browser.close(); }
}, BUSY_MAC);
