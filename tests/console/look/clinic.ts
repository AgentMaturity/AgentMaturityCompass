import type { Browser, BrowserContextOptions } from "@playwright/test";
import { ChatStandIn } from "./chatStandIn.js";
import { keyStore, type KeyStore } from "./keyStandIn.js";
import { withLook, type Answers, type Look } from "./standIn.js";

/** A small story for the tests of the chat: the chats of a clinic. Every answer is made up, no AI wrote it. */
export const HOURS = "**Our holiday opening hours**\n\nNorth Clinic is closed on 25 and 26 December and on 1 January. On all other working days we are open as usual. In an emergency, call 112.";
export const MEDICINE = `| Day | Clinic | Medicine |
| --- | --- | --- |
| Thursday, 24 December | Open until 13:00 | Until 12:30 |
| 25 and 26 December | Closed | No |
| Monday, 28 December | Open as usual | From 08:00 |
| Friday, 1 January | Closed | No |

Tip: people who take medicine every day should come on 23 or 24 December.`;
export const SHORT = "You can fetch medicine on 24 December until 12:30, and again from 28 December, 08:00.";
export const CLAUDE = { provider: "anthropic", model: "claude-opus-5-6", name: "Claude Opus 5.6", leaves: null, pictures: true };
export const GPT = { provider: "openai", model: "gpt-5.5", name: "GPT-5.5", leaves: null, pictures: true };
export const QWEN = { provider: "ollama", model: "qwen3:4b", name: "qwen3:4b", leaves: false, pictures: false };
const DAY = 86_400_000;

/** Yesterday and today are days of the calendar, so a chat of "today" must not begin before midnight. */
const today = (minutes: number) => Math.max(new Date().setHours(0, 1, 0, 0), Date.now() - minutes * 60_000);

/** The stand-in with five chats. The last one is about the opening hours, and Claude answers in it. */
export function clinic(patch: Partial<ChatStandIn> = {}): ChatStandIn {
  const chats = new ChatStandIn({ keys: keyStore({ saved: ["anthropic", "openai"], running: ["ollama"] }), about: { used: [], ask: null }, skills: [], ...patch });
  const say = (at: number, title: string, ai: { provider: string; model: string }, ...talk: string[]) =>
    chats.add(talk, { at, title, provider: ai.provider as "ollama", model: ai.model });
  say(Date.now() - 6 * DAY, "Names for the evening clinic", GPT, "Five names for our evening clinic.", "- North Clinic After Six\n- The Evening Desk\n- Late Hours");
  say(Date.now() - DAY, "Table of stock orders", QWEN, "Make a table of what we must order.", "| Thing | We have | Order |\n| --- | --- | --- |\n| Gloves, size M | 12 boxes | 40 boxes |");
  say(Date.now() - DAY, "The supplier contract in ten lines", CLAUDE, "What does this supplier contract say?", "- It runs until 31 March and then for one more year.");
  say(today(200), "Explain the new vaccine rules", GPT, "Explain this new rule in simple words.", "The text asks three things of you.");
  say(today(2), "Holiday opening hours", CLAUDE, "Write a short text for our patients. We are closed on 25 and 26 December and on 1 January.", HOURS,
    "Add when they can fetch their medicine, as a small table.", MEDICINE);
  return chats;
}

export interface Chatting extends Look { readonly chats: ChatStandIn }
/** Opens the chat page in a browser that knows three AIs. */
export function withChat(browser: Browser, run: (look: Chatting) => Promise<void>, { chats = clinic(), knows = [CLAUDE, GPT, QWEN], at = "", ...more }: {
  chats?: ChatStandIn; knows?: object[]; at?: string; options?: BrowserContextOptions; answers?: Partial<Answers>;
} = {}): Promise<void> {
  return withLook(browser, async (look) => {
    await look.context.addInitScript((ais) => { if (!localStorage.getItem("amc-chat-ais")) localStorage.setItem("amc-chat-ais", ais); }, JSON.stringify(knows));
    await look.page.goto(`${look.console}/chat${at}`);
    await look.page.locator("#c-in, .c-over, .c-fail").first().waitFor(); // a finished chat has no field
    await run({ ...look, chats });
  }, { locale: "en-GB", ...more.options }, { chat: chats, ...more.answers });
}

/** The person at this computer before there is an account. */
const FIRST = { userId: "this-computer", username: "this-computer", roles: ["OPERATOR"], thisComputer: true, account: false };

/** An AMC on its first day: no chat, no key, and a browser that never chose an AI. */
export function firstDay(browser: Browser, keys: Partial<KeyStore>, run: (look: Chatting & { keys: KeyStore }) => Promise<void>, more: Partial<ChatStandIn> = {}, options: BrowserContextOptions = {}): Promise<void> {
  const store = keyStore(keys);
  const chats = new ChatStandIn({ keys: store, about: { used: [], ask: null }, skills: [], say: () => ({ text: SHORT }), ...more });
  return withChat(browser, (look) => run({ ...look, keys: store }), { chats, knows: [], options, answers: more.role === "FIRST" ? { me: FIRST } : {} });
}

/** The drafts of these chats, as this window keeps them. */
export const drafts = (page: Look["page"], ...ids: string[]) => page.evaluate(`import("./assets/chat/bar.js").then(({ draft }) => ${JSON.stringify(ids)}.map((id) => draft(id)))`);

/** Another chat takes the place of `old`. Until `release`, AMC does not answer the first read of it. `reading`: its number. `fail`: the answer is a mistake then. */
export async function holdReplacement(page: Look["page"], old: string, fail = false): Promise<{ reading: Promise<string>; release: () => void }> {
  let read!: (id: string) => void, release!: () => void, first = true;
  const reading = new Promise<string>(resolve => { read = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/native-tasks/*?*", async route => {
    const url = new URL(route.request().url()), id = url.pathname.split("/").at(-1)!;
    if (first && route.request().method() === "GET" && id !== old && url.searchParams.get("cursor") === "0") {
      first = false;
      read(id);
      await held;
      if (fail) return route.fulfill({ status: 503, json: { ok: false, error: "AMC is busy." } });
    }
    return route.fallback();
  });
  return { reading, release };
}

/** Hold the first read of a replacement chat until the person has typed in the original one. */
export async function typeDuringReplacement(page: Look["page"], old: string, press: () => Promise<void>): Promise<void> {
  const words = "And the opening hours on Friday?";
  await page.evaluate('import("./assets/chat/bar.js").then(({ keepDraft }) => keepDraft("elsewhere", "My other draft"))');
  const { reading, release } = await holdReplacement(page, old);
  try {
    await press();
    await reading;
    await page.locator("#c-in").fill(words);
  } finally { release(); }
  const readId = await reading;
  await page.waitForURL(url => url.searchParams.get("chat") === readId);
  if (JSON.stringify(await drafts(page, old, "elsewhere")) !== JSON.stringify(["", "My other draft"])) throw new Error("The drafts did not stay with their chats.");
  if (await page.locator("#c-in").inputValue() !== words) throw new Error("The words did not go with the chat.");
}
