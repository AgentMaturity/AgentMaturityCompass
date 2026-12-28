import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { ChatStandIn } from "./chatStandIn.js";
import { SHORT } from "./clinic.js";
import { madeUp } from "./keyStandIn.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { answer, health, review } from "./connectionsStandIn.js";

test("the hook list uses the same provider as the watch page", () => {
  expect(answer("/api/v1/watch/hooks","GET")).toMatchObject({body:{data:{hooks:[{provider:"codex"}]}}});
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Connect something", { timeout: BUSY_MAC }, () => {
  test("an approver can inspect connections without a setup prompt", async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base }) => {
        for (const path of ["/integrations", "/connect", "/connect?what=ai"]) {
          await page.goto(base + path);
          await page.getByText("An owner connects AIs and accounts here.", { exact: true }).waitFor();
          expect(await page.locator("main .btn.go, [data-act=choose], dialog[open]").count()).toBe(0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
      }, { viewport: { width: 720, height: 900 } }, { me: { userId: "reader", username: "reader", roles: ["APPROVER"] }, instead: answer });
    } finally { await browser.close(); }
  });

  for (const colorScheme of ["dark","light"] as const) test("the wall, watching and tools · " + colorScheme, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, trouble }) => {
        await page.goto(base + "/connect");
        await page.locator(".l-wall").waitFor();
        expect(await page.locator(".l-way").count()).toBe(5);
        await page.goto(base + "/connect?what=agent&app=codex");
        await page.locator(".u-letter").getByText(/AMC keeps the name/).waitFor();
        expect(await page.locator(".l-page").innerText()).not.toContain("AMC cannot ask first");
        expect(await page.getByRole("button", { name: "Start watching" }).count()).toBe(0);
        const paper = review(), calls: unknown[] = [];
        paper.files[0]!.path = "/Home/Clinic/settings";
        paper.files[0]!.diff += "\nmore lines".repeat(400);
        const change = {op:"install",provider:"codex",programDir:"~/Clinic/",agentId:"clinic",mode:"observe"};
        await page.route("**/api/v1/a4/connections/watch", route => {
          const request = route.request();
          calls.push(request.postDataJSON());
          expect(Boolean(request.headers()["x-amc-native-csrf"])).toBe(true);
          return route.fulfill({json:{ok:true,data:calls.length === 1 ?
            {...paper,...change,programDir:"/Home/Clinic",workspace:"/AMC",capability:"observe",expiresAt:new Date(Date.now()+604800000).toISOString()} :
            {provider:"codex",agentId:"clinic",mode:"observe",installed:true,expiresAt:new Date(Date.now()+604800000).toISOString()}}});
        });
        await page.route("**/api/v1/watch/hooks/codex/health", route=>route.fulfill({json:{ok:true,data:{...health,
          status:"observed",mode:"observe",agentId:"clinic",installation:{...health.installation,state:"installed"},
          evidence:{state:"verified",eventCount:1,lastEvent:{eventId:"first",observedAt:new Date().toISOString()}}}}}));
        await page.locator("#program-folder").fill(change.programDir);
        await page.locator("#watch-agent").selectOption("clinic");
        await page.getByRole("button",{name:"Show me what changes"}).click();
        await page.getByText("AMC adds one file to this folder.").waitFor();
        expect(await page.locator(".l-review .facts").innerText()).toContain("/Home/Clinic");
        expect(await page.locator(".l-file pre").isVisible()).toBe(false);
        await page.getByText("Show the file").click();
        await page.getByText("Add one line",{exact:false}).waitFor();
        expect(await page.locator(".l-file pre").evaluate(el=>el.clientHeight <= 320 && el.scrollHeight > el.clientHeight)).toBe(true);
        for (const width of [1440,1024,720]) {
          await page.setViewportSize({width,height:768});
          expect(await page.locator(".l-confirm").evaluate(el=>el.getBoundingClientRect().bottom <= innerHeight + 1)).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        expect(calls).toEqual([{action:"preview",change}]);
        await page.getByRole("button",{name:"Start watching"}).evaluate(button=>{(button as HTMLElement).click(); (button as HTMLElement).click();});
        await page.getByText("The file is in the folder.").waitFor();
        await page.locator("#main").getByText(/^First record at .+\.$/).waitFor();
        await page.getByRole("link",{name:"Open Evidence"}).waitFor();
        await page.locator(".u-scene.on").waitFor();
        expect(calls).toEqual([{action:"preview",change},{action:"apply",reviewId:paper.reviewId,digest:paper.digest}]);
        await page.goto(base + "/connect?what=agent&app=codex");
        await page.getByRole("button", { name: "My own program" }).click();
        await page.getByRole("button", { name: "Node" }).click();
        expect(await page.locator(".u-code").innerText()).toContain("node agent.js");
        await page.goto(base + "/connect?what=tool");
        await page.getByText("AMC cannot ask first for this place yet.").waitFor();
        const places: unknown[] = [];
        await page.route("**/api/v1/mcp/servers/place**", route => {
          const request = route.request();
          expect(new URL(request.url()).pathname).toBe("/api/v1/mcp/servers/place");
          expect(request.headers()["x-amc-native-csrf"]).toBe("stand-in");
          places.push(request.postDataJSON());
          return route.fulfill({ json: { ok: true, data: { state: "change", digest: "a".repeat(64), diff: "+ ./Letters/**",
            tools: ["fs.read"], gone: [], still: false, tried: false } } });
        });
        await page.getByRole("textbox", { name: /Folder inside/ }).fill("Letters");
        await page.keyboard.press("Enter");
        const reviewBox = page.getByRole("dialog", { name: "Sign a change" });
        await reviewBox.getByText("Agents may read files in Letters?", { exact: true }).waitFor();
        await reviewBox.getByText("+ ./Letters/**", { exact: true }).waitFor();
        expect(places).toEqual([{ step: { give: "folder", place: "Letters", save: false } }]);
        for (const width of [1920,1366,1024,720]) {
          await page.setViewportSize({ width, height: 768 });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        expect(trouble).toEqual([]);
      }, { colorScheme }, { instead: answer });
    } finally { await browser.close(); }
  });

  for (const provider of ["stub","anthropic","chatgpt"]) test("a computer without an account gets an answer via " + provider, async () => {
    const browser = await startBrowser();
    const me = { userId: "this-computer", username: "this-computer", roles: ["OPERATOR"], thisComputer: true, account: false };
    const chat = new ChatStandIn({ role: "FIRST", about: { used: [], ask: null }, order: [], say: () => ({ text: SHORT }) });
    try {
      await withLook(browser, async ({ page, console: base }) => {
        const personal: string[] = [];
        page.on("request", r => { const path = new URL(r.url()).pathname; if (/\/api\/v1\/(skills|about-you)/.test(path)) personal.push(`${r.method()} ${path}`); });
        await page.goto(base + "/connect?what=ai" + (provider === "anthropic" ? "&way=key" : ""));
        const sheet = page.getByRole("dialog", { name: "Which AI should answer?" });
        const press = (name: RegExp) => sheet.getByRole("button", { name }).click();
        if (provider === "anthropic") {
          await sheet.locator("#u-key").fill(madeUp("anthropic","good"));
          await press(/^Lock it in and test it/);
        } else if (provider === "chatgpt") {
          await press(/^Continue with ChatGPT/);
          await sheet.getByRole("checkbox", { name: /Keep me signed in/ }).waitFor();
          await press(/^Continue with ChatGPT/);
        } else await press(/^Look first, with made-up answers/);
        await page.waitForURL("**/chat?chat=new");
        await page.getByRole("textbox", { name: "Your message" }).fill("When can I come?");
        await page.keyboard.press("Enter");
        await expect.poll(() => page.locator(".c-turn.is-last .c-text").innerText(), { timeout: 20_000 }).toBe(SHORT);
        const started = chat.sent.find(r => r.path.endsWith("/native-tasks") && r.body.provider)?.body;
        expect(started?.provider).toBe(provider);
        expect(personal).toEqual(provider === "stub" ? ["GET /api/v1/about-you"] : ["GET /api/v1/about-you", "PATCH /api/v1/about-you"]);
        expect(chat.order).toEqual(provider === "stub" ? [] : [{ provider, model: started?.model }]);
      }, {}, { me, chat, instead: (path, method) => path === "/api/v1/about-you" && method === "GET" && answer(path, method) });
    } finally { await browser.close(); }
  });

  test("Studio opens the shared chooser", () => withStudio(async (page, base) => {
    await page.goto(base + "/console/connect");
    await page.locator(".l-main").click();
    await page.getByRole("dialog", { name: "Which AI should answer?" }).waitFor();
  }));
});
