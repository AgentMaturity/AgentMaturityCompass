import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AI_COMPANIES } from "../../../src/llm/aiCompanies.js";
import { ChatStandIn } from "./chatStandIn.js";
import { CLAUDE, SHORT, firstDay as onTheFirstDay, withChat, type Chatting } from "./clinic.js";
import { MODEL_SERVERS, keyStore, madeUp, type KeyStore } from "./keyStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** From the first key press to the answer: a person who has no AI yet asks something, and gets it answered. */
const QUESTION = "How do I write to a patient who missed a visit?";

const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const sheet = (page: Page) => page.getByRole("dialog", { name: "Which AI should answer?" });
const press = (page: Page, name: string | RegExp) => sheet(page).getByRole("button", { name }).click();
const answered = (page: Page) => expect.poll(() => page.locator(".c-turn.is-last .c-text").innerText(), { timeout: 20_000 }).toBe(SHORT);
const starts = (chats: ChatStandIn) => chats.sent.filter(({ path }) => path.endsWith("/native-tasks")).map(({ body: { provider, model, prompt } }) => ({ provider, model, prompt }));

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("which AI should answer", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const firstDay = (keys: Partial<KeyStore>, run: (look: Chatting & { keys: KeyStore }) => Promise<void>, more: Partial<ChatStandIn> = {}, options = {}) =>
    onTheFirstDay(browser, keys, run, more, options);
  /** The person writes first. AMC asks for an AI only when the words are to go out. */
  const asks = async (page: Page) => {
    await page.keyboard.type(QUESTION);
    await page.keyboard.press("Enter");
    await sheet(page).getByText("Your words are kept.").waitFor();
  };

  for (const from of ["Chat", "Connections"]) test(`each way to connect an AI opens its own step from ${from}`, () =>
    firstDay({}, async ({ page, console: base }) => {
      if (from === "Chat") await asks(page);
      else await page.goto(base + "/connect?what=ai");

      await press(page, /^Continue with ChatGPT/);
      await sheet(page).getByRole("heading", { name: "You sign in on OpenAI's page." }).waitFor();
      await press(page, "All ways");
      await press(page, /^Paste a key/);
      await sheet(page).locator("#u-key").waitFor();
      await press(page, "All ways");
      await press(page, /^Use an AI on this computer/);
      await sheet(page).getByRole("heading", { name: "Nothing found." }).waitFor();
      await press(page, "All ways");
      await press(page, /^Connect OpenRouter/);
      await sheet(page).getByRole("button", { name: "$25" }).waitFor();
      await press(page, "All ways");

      await press(page, /^Look first, with made-up answers/);
      if (from === "Chat") await answered(page);
      else await page.waitForURL("**/chat?chat=new");
    }, from === "Chat" ? {} : { role: "FIRST" }));

  for (const colorScheme of ["dark", "light"] as const) test(`a pasted key answers the words that waited, and stands nowhere afterwards: ${colorScheme}`, () => firstDay({ running: Object.keys(MODEL_SERVERS) }, async ({ page, chats, trouble }) => {
    const key = madeUp("anthropic", "good");
    await asks(page);
    expect(await sheet(page).locator(".u-kept q").innerText()).toBe(QUESTION);
    expect(await sheet(page).locator(".u-way strong").allInnerTexts()).toEqual([
      "qwen3:4b", "small-one", "vLLM Chat", "llama.cpp Chat", "Continue with ChatGPT", "Paste a key", "Another AI on this computer", "Connect OpenRouter", "Look first, with made-up answers"
    ]);
    await picture(page, `ways-1440-${colorScheme}`);
    await press(page, /^Paste a key/);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("u-key");
    expect(await sheet(page).getByRole("button", { name: "Lock it in and test it" }).isDisabled()).toBe(true);
    await page.waitForTimeout(600);
    await picture(page, `ways-key-1440-${colorScheme}`);
    await page.keyboard.type(key);
    expect(await sheet(page).locator("#u-say").innerText()).toBe("This looks like a key from Anthropic.\nThe test costs nothing. No AI gets a question.");
    await page.waitForTimeout(300);
    await picture(page, `ways-key-on-1440-${colorScheme}`);
    await page.keyboard.press("Enter");
    await answered(page);
    expect(await sheet(page).count()).toBe(0);
    expect(await page.locator(".c-you").innerText()).toContain(QUESTION);
    expect(await page.locator(".c-turn.is-last .c-meta").innerText()).toContain("Claude Opus 5.6");
    expect(starts(chats)).toEqual([{ provider: "anthropic", model: "claude-opus-5-6", prompt: QUESTION }]);
    const kept = await page.evaluate(() => [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.documentElement.outerHTML,
      ...[...document.querySelectorAll("input, textarea")].map((element) => (element as HTMLInputElement).value)].join("\n"));
    expect(kept.includes(key)).toBe(false);
    expect(trouble).toEqual([]);
  }, {}, { colorScheme }));

  test("in the example the made-up AI answers at once, and the menu names the one way to real AIs", () => withChat(browser, async ({ page, chats, trouble }) => {
    const chip = page.getByRole("button", { name: /^Which AI answers/ });
    expect(await chip.innerText()).toContain("Made-up answers");
    await page.keyboard.type(QUESTION);
    await page.keyboard.press("Enter");
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "stub", model: undefined, prompt: QUESTION }]);
    await page.getByRole("button", { name: "New chat" }).first().click();
    await chip.click();
    expect(await sheet(page).getByRole("button").allInnerTexts()).toEqual(["Made-up answers\nNo AI runs. AMC makes up the answers.", "Use AMC for real\nThen Claude, GPT or an AI on this computer can answer."]);
    await press(page, /^Use AMC for real/);
    expect(await page.getByRole("dialog", { name: "Use AMC for real" }).locator("code").innerText()).toBe("amc");
    expect(trouble).toEqual([]);
  }, { chats: new ChatStandIn({ demo: true, about: { used: [], ask: null }, skills: [], say: () => ({ text: SHORT }) }), knows: [], answers: { me: { userId: "local-demo", username: "demo", roles: ["VIEWER"] } } }));

  test("a refused key is not kept: the sheet says so, and the right one goes in after it", () => firstDay({}, async ({ page, keys }) => {
    await asks(page);
    await press(page, /^Paste a key/);
    await page.keyboard.type(madeUp("anthropic", "bad"));
    await press(page, "Lock it in and test it");
    await sheet(page).getByText("Anthropic did not accept this key.").waitFor();
    expect(await sheet(page).locator("#u-key").inputValue()).toBe("");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("u-key");
    expect(keys.saved).toEqual([]);
    await picture(page, "ways-key-no-1440-dark");
    await page.keyboard.type(madeUp("anthropic", "good"));
    await page.keyboard.press("Enter");
    await answered(page);
  }));

  test("AMC does not know the company by the key: the person says it. Without a test and a list the AI gets a name", () => firstDay({}, async ({ page, chats }) => {
    await asks(page);
    await press(page, /^Paste a key/);
    await page.keyboard.type(madeUp("together", "good"));
    expect(await sheet(page).getByRole("group", { name: "Which company is it from?" }).getByRole("button").count()).toBe(AI_COMPANIES.length);
    expect(await sheet(page).getByRole("button", { name: /^Lock it in/ }).isDisabled()).toBe(true);
    await picture(page, "ways-key-whose-1440-dark");
    await press(page, "Together");
    await sheet(page).getByText("AMC has no test for a key from Together.").waitFor();
    await press(page, "Lock it in");
    await sheet(page).getByRole("heading", { name: "Which AI of Together?" }).waitFor();
    await sheet(page).getByRole("textbox").fill("maker/some-model");
    await press(page, "Use this one");
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "together", model: "maker/some-model", prompt: QUESTION }]);
  }));

  test("no internet: the key is saved and not tested, and a second test brings the answer", () => firstDay({ away: ["anthropic"] }, async ({ page, keys }) => {
    await asks(page);
    await press(page, /^Paste a key/);
    await page.keyboard.type(madeUp("anthropic", "good"));
    await press(page, "Lock it in and test it");
    await sheet(page).getByRole("heading", { name: "Saved, not tested." }).waitFor();
    expect(await sheet(page).locator(".u-lock").innerText()).toContain("AMC could not reach Anthropic");
    await picture(page, "ways-untested-1440-dark");
    keys.away = [];
    await press(page, "Test it again");
    await answered(page);
  }));

  test("AMC cannot open its keys: it says what to do, and looks again", () => firstDay({ locked: true }, async ({ page, keys }) => {
    await asks(page);
    await press(page, /^Paste a key/);
    await sheet(page).getByRole("heading", { name: "AMC cannot open your keys." }).waitFor();
    expect(await sheet(page).locator(".u-lock").innerText()).toContain("start it again with: amc up");
    keys.locked = false;
    await press(page, "Look again");
    await sheet(page).locator("#u-key").fill(madeUp("anthropic", "good"));
    await press(page, "Lock it in and test it");
    await answered(page);
  }));

  test("an AI on this computer: found, chosen by name, and the words stay here", () => firstDay({ running: ["ollama"] }, async ({ page, chats, keys }) => {
    await asks(page);
    await press(page, /^Another AI on this computer/);
    await sheet(page).getByRole("heading", { name: "AMC looked and found Ollama." }).waitFor();
    expect(await sheet(page).locator(".u-tile strong").allInnerTexts()).toEqual(["LM Studio", "Ollama", "vLLM"]);
    expect(await sheet(page).locator(".u-row").innerText()).toContain("Stay on this computer");
    await page.waitForTimeout(600);
    await picture(page, "ways-local-1440-dark");
    await sheet(page).getByRole("combobox", { name: "Which AI?" }).selectOption("large:cloud");
    expect(await sheet(page).locator(".u-row").innerText()).toContain("Go to the cloud of Ollama");
    await sheet(page).getByRole("combobox", { name: "Which AI?" }).selectOption("qwen3:4b");
    const before = keys.asked.length;
    await press(page, "Use Ollama");
    await answered(page);
    expect(keys.asked.slice(before).filter(one => one.action === "models")).toEqual([{ action: "models", provider: "ollama" }]);
    expect(starts(chats)).toEqual([{ provider: "ollama", model: "qwen3:4b", prompt: QUESTION }]);
    expect(await page.locator(".c-goes").innerText()).toBe("Your words stay on this computer.");
  }));

  test("nothing runs on this computer: the sheet says what to start, and looks again", () => firstDay({}, async ({ page, keys }) => {
    await asks(page);
    await press(page, /^Use an AI on this computer/);
    await sheet(page).getByRole("heading", { name: "Nothing found." }).waitFor();
    await picture(page, "ways-none-1440-dark");
    keys.running = ["lmstudio"];
    await press(page, "Look again");
    await press(page, "Use LM Studio");
    await answered(page);
  }));

  test("OpenRouter: the person says yes on its page, with a limit and an end, and AMC waits for it", () => firstDay({}, async ({ page, context, keys, chats }) => {
    await asks(page);
    await press(page, /^Connect OpenRouter/);
    await press(page, "$25");
    await press(page, "A week");
    expect(await sheet(page).getByRole("button", { name: "$25" }).getAttribute("aria-pressed")).toBe("true");
    await picture(page, "ways-openrouter-1440-dark");
    const tab = context.waitForEvent("page");
    await press(page, "Connect OpenRouter");
    await tab;
    await sheet(page).getByRole("heading", { name: "AMC waits for you." }).waitFor();
    const link = sheet(page).getByRole("link", { name: "Open the page again" });
    expect([await link.getAttribute("href"), await link.getAttribute("rel")]).toEqual(["https://openrouter.ai/auth?state=made-up", "noopener noreferrer"]);
    await picture(page, "ways-wait-1440-dark");
    await answered(page);
    expect(keys.asked).toContainEqual({ action: "begin", provider: "openrouter", limitUsd: 25, days: 7 });
    expect(starts(chats)).toEqual([{ provider: "openrouter", model: "meta/made-up-model", prompt: QUESTION }]);
  }));

  test("the person says no on that page: nothing is connected, and the words are still there", () => firstDay({ signIn: { state: "waiting", asks: 2, ends: "denied" } }, async ({ page }) => {
    await asks(page);
    await press(page, /^Connect OpenRouter/);
    await press(page, "Connect OpenRouter");
    await sheet(page).getByRole("heading", { name: "Nothing was connected." }).waitFor();
    expect(await sheet(page).locator(".u-lock").innerText()).toContain("You said no on OpenRouter's page");
    await page.keyboard.press("Escape");
    expect(await sheet(page).count()).toBe(0);
    expect(await field(page).inputValue()).toBe(QUESTION);
  }));

  test("an AMC without the sign-in for ChatGPT has no row for it", () => firstDay({ plan: null }, async ({ page }) => {
    await asks(page);
    expect(await sheet(page).locator(".u-way strong").first().innerText()).toBe("Paste a key");
  }));

  test("a ChatGPT plan: one yes on the page of OpenAI brings the answer", () => firstDay({}, async ({ page, keys, chats }) => {
    await asks(page);
    await press(page, /^Continue with ChatGPT/);
    await sheet(page).getByRole("heading", { name: "You sign in on OpenAI's page." }).waitFor();
    expect(await sheet(page).getByRole("checkbox", { name: "Keep me signed in on this computer" }).isChecked()).toBe(true);
    await page.waitForTimeout(600);
    await picture(page, "ways-chatgpt-1440-dark");
    await press(page, "Continue with ChatGPT");
    await answered(page);
    expect(keys.asked).toContainEqual({ action: "plan-begin", keep: true });
    expect(starts(chats)).toEqual([{ provider: "chatgpt", model: "gpt-5.5", prompt: QUESTION }]);
  }));

  test("made-up answers need no AI, and every one of them says that it is made up", () => firstDay({}, async ({ page, chats }) => {
    await asks(page);
    await press(page, /^Look first, with made-up answers/);
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "stub", model: undefined, prompt: QUESTION }]);
    expect(await page.locator(".c-turn.is-last").innerText()).toContain("Made-up data. No AI ran.");
  }));

  test("Escape, another way and the way back lose nothing", () => firstDay({}, async ({ page }) => {
    await asks(page);
    await press(page, /^Paste a key/);
    await page.keyboard.type(madeUp("anthropic", "good"));
    await press(page, "All ways");
    expect(await sheet(page).locator(".u-kept q").innerText()).toBe(QUESTION);
    await press(page, /^Paste a key/);
    expect(await sheet(page).locator("#u-key").inputValue()).toBe("");
    await press(page, "Where do I get one?");
    expect(await sheet(page).getByRole("link").count()).toBe(AI_COMPANIES.length);
    await picture(page, "ways-where-1440-dark");
    await page.keyboard.press("Escape");
    expect(await field(page).inputValue()).toBe(QUESTION);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("c-in");
    await page.keyboard.press("Enter");
    await sheet(page).getByText("Your words are kept.").waitFor();
  }));

  test("an idea brings its words along", () => firstDay({}, async ({ page, chats }) => {
    await page.getByRole("button", { name: "Plan my week" }).click();
    expect(await sheet(page).locator(".u-kept q").innerText()).toBe("Plan my week");
    await press(page, /^Look first/);
    await answered(page);
    expect(starts(chats).map(({ prompt }) => prompt)).toEqual(["Plan my week"]);
  }));

  test("only an owner may save a key: another person uses what is there, and hears whom to ask", () => firstDay({ saved: ["together"] }, async ({ page, chats }) => {
    await page.keyboard.type(QUESTION);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Choose one" }).click(); // a key is there, and nobody said which AI
    await page.getByRole("button", { name: "All AIs of Together" }).click();
    await page.getByRole("textbox", { name: /Type the name of the AI/ }).fill("maker/some-model");
    await page.keyboard.press("Enter");
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "together", model: "maker/some-model", prompt: QUESTION }]);
  }, { role: "OPERATOR" }));

  test("another person asks the AI that an owner has connected at once, and sees the others of that company", () => firstDay({ saved: ["anthropic"] }, async ({ page, chats }) => {
    const choose = page.getByRole("button", { name: /^Which AI answers/ });
    await choose.click();
    await page.getByRole("button", { name: "All AIs of Anthropic" }).click();
    await page.getByRole("dialog", { name: "Which AI of Anthropic?" }).getByText("Your words go to Anthropic").first().waitFor();
    await page.keyboard.press("Escape");
    await choose.click();
    await page.getByRole("button", { name: /^Connect another AI/ }).click();
    await expect.poll(() => sheet(page).locator(".u-way strong").allInnerTexts()).toEqual(["Use Claude", "Use an AI on this computer", "Look first, with made-up answers"]);
    await page.keyboard.press("Escape");
    await field(page).fill(QUESTION);
    await page.keyboard.press("Enter");
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "anthropic", model: expect.stringMatching(/^claude-/), prompt: QUESTION }]);
  }, { role: "OPERATOR" }));

  test("another person without any AI can use one on this computer, and hears whom to ask for the others", () => firstDay({ running: ["ollama"] }, async ({ page, chats }) => {
    await asks(page);
    expect(await sheet(page).innerText()).toContain("An owner of this workspace can connect Claude, GPT and others. Ask one of them.");
    expect(await sheet(page).locator(".u-way strong").allInnerTexts()).toEqual(["qwen3:4b", "Another AI on this computer", "Look first, with made-up answers"]);
    await press(page, /^qwen3:4b/);
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "ollama", model: "qwen3:4b", prompt: QUESTION }]);
  }, { role: "OPERATOR" }));

  test("a new key for a company that has one: AMC asks before it replaces the old one", () => {
    const store = keyStore({ saved: ["anthropic"], refused: ["anthropic"] });
    const chats = new ChatStandIn({ keys: store, about: { used: [], ask: null }, skills: [], say: () => (store.refused.length > 0 ? { text: "", end: "error", code: "KEY_REFUSED" } : { text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await page.keyboard.type(QUESTION);
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Put in a new key" }).click();
      await sheet(page).locator("#u-key").fill(madeUp("anthropic", "good"));
      await press(page, "Lock it in and test it");
      await sheet(page).getByText("A key from Anthropic is saved. Replace it?").waitFor();
      await picture(page, "ways-replace-1440-dark");
      await press(page, "Replace it");
      await answered(page);
      expect(await page.locator(".c-you").count()).toBe(1);
      expect(store.asked).toContainEqual({ action: "save", provider: "anthropic", confirmed: true });
    }, { chats, knows: [CLAUDE] });
  });

  const addressField = async (page: Page) => {
    await asks(page);
    await press(page, /^Use an AI on this computer/);
    await press(page, "Type its address");
  };

  test("an AI at the signed address answers the waiting question", () => firstDay({}, async ({ page, chats, keys }) => {
    await addressField(page);
    await page.locator("#u-which").selectOption("ollama");
    await page.locator("#u-at").fill("localhost:23456/v1/");
    keys.running = ["ollama"];
    await press(page, "Use this address");
    await sheet(page).getByText(/AMC asks it at http:\/\/127.0.0.1:23456/).waitFor();
    expect(chats.settings.shared["ai.addresses"]).toEqual({ ollama: "http://127.0.0.1:23456" });
    await press(page, "Use Ollama");
    await answered(page);
    expect(starts(chats)).toEqual([{ provider: "ollama", model: "qwen3:4b", prompt: QUESTION }]);
  }));

  test("the address starts with the chosen program and can return to its usual place", () =>
    firstDay({ running: ["ollama"] }, async ({ page, chats }) => {
      await asks(page);
      await press(page, /^Another AI on this computer/);
      await press(page, "Another address");
      expect(await page.locator("#u-which").inputValue()).toBe("ollama");
      await page.locator("#u-at").fill("127.0.0.1:23456");
      await press(page, "Use this address");
      await press(page, "Use the usual address again");
      await press(page, "Another address");
      expect(chats.settings.asked.at(-1)?.values).toEqual({ "ai.addresses": {} });
    }));

  for (const [address, reason] of [["http://example.org", "another computer"], ["localhost:23456 other", "not a whole address"]] as const)
    test("the address field explains why it cannot take " + address, () => firstDay({}, async ({ page, chats }) => {
      await addressField(page);
      await page.locator("#u-at").fill(address);
      await press(page, "Use this address");
      await sheet(page).getByText(new RegExp(reason)).waitFor();
      expect(chats.settings.asked.filter(a => a.values?.["ai.addresses"])).toEqual([]);
    }));

  test("an operator can look again without changing an address", () => withChat(browser, async ({ page }) => {
    await asks(page);
    await press(page, /^Use an AI on this computer/);
    await sheet(page).getByText("Nothing found.").waitFor();
    expect(await sheet(page).getByText("Type its address").count()).toBe(0);
  }, { chats: new ChatStandIn({ keys: keyStore({}), role: "OPERATOR", about: { used: [], ask: null }, skills: [] }), knows: [],
    answers: { me: { userId: "operator", username: "operator", roles: ["OPERATOR"] } } }));

  test("choosing an address before signing in leads to an account", () => firstDay({}, async ({ page }) => {
    await addressField(page);
    await sheet(page).getByRole("button", { name: "Make an account" }).waitFor();
    expect(await page.locator("#u-at").count()).toBe(0);
  }, { role: "FIRST" }));

  test("the first chat replaces the sentence about where the words go", () => firstDay({}, async ({ page }) => {
    expect(await page.locator(".c-whom").innerText()).toContain("Your words go only to the AI that you choose.");
    await asks(page);
    await press(page, /^Look first/);
    await answered(page);
    expect(await page.locator(".c-whom").count()).toBe(0);
  }));
  test("pasting a search key leads to a question before search starts", () => firstDay({}, async ({ page, console: base, keys }) => {
    await page.goto(base + "/integrations?view=ais#web-search");
    await page.locator("#web-search").getByText("Paste a key").click();
    await page.locator("#u-key").fill(madeUp("anthropic", "good"));
    await page.getByRole("button", { name: "Lock it in and test it" }).click();
    await page.getByRole("heading", { name: "Let Claude search for every AI here?" }).waitFor();
    expect(keys.saved).toContain("anthropic");
  }));
});

test("the four program addresses match the routes used by AMC", async () => {
  const { usualBase } = await import("../../../src/llm/workspaceAis.js");
  const { USUAL } = await import("../../../src/console/assets/look/parts/waysView.js");
  expect(USUAL).toEqual(Object.fromEntries(Object.keys(MODEL_SERVERS).map(id => [id, new URL(usualBase(id)!).host])));
});
