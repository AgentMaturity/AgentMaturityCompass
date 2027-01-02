import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ChatStandIn } from "./chatStandIn.js";
import { CLAUDE, GPT, clinic, withChat, type Chatting } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook } from "./standIn.js";
import { SettingsStandIn } from "./settingsStandIn.js";

/** Pictures in a message: dropped, made small enough, and seen again in the question. */
pageIsThere("chat");
const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const chips = (page: Page) => page.locator(".c-bar .c-files li");
interface Wish { name: string; width: number; height: number; type?: string; clear?: boolean; onItsSide?: boolean; words?: string }

/** Makes files in the page and drops them on the chat. A picture is a photo: soft colours with a little noise. */
async function drop(page: Page, wishes: Wish[], how: "drop" | "over" = "drop"): Promise<number[]> {
  return page.evaluate(async ([all, event]) => {
    const make = async ({ name, width, height, type = "image/jpeg", clear, onItsSide, words }: Wish): Promise<File> => {
      if (words !== undefined) return new File([words], name, { type });
      const canvas = Object.assign(document.createElement("canvas"), { width, height }), pen = canvas.getContext("2d")!;
      if (!clear) {
        const colours = pen.createLinearGradient(0, 0, width, 0);
        colours.addColorStop(0, "rgb(200,40,40)");
        colours.addColorStop(1, "rgb(40,40,200)");
        pen.fillStyle = colours;
        pen.fillRect(0, 0, width, height);
        const tile = pen.createImageData(256, 256);
        for (let at = 0; at < tile.data.length; at += 4) tile.data.set([90, 90, 90, (at * 7919) % 40], at);
        const small = Object.assign(document.createElement("canvas"), { width: 256, height: 256 });
        small.getContext("2d")!.putImageData(tile, 0, 0);
        pen.fillStyle = pen.createPattern(small, "repeat")!;
        pen.fillRect(0, 0, width, height);
      }
      const blob = await new Promise<Blob>((done) => { canvas.toBlob((one) => done(one!), type, 0.95); });
      if (!onItsSide) return new File([blob], name, { type });
      // A camera writes "turn me by a quarter" into the head of the file (orientation 6).
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const turn = [0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
      return new File([bytes.slice(0, 2), new Uint8Array(turn), bytes.slice(2)], name, { type });
    };
    const data = new DataTransfer(), files = [];
    for (const one of all) files.push(await make(one));
    for (const file of files) data.items.add(file);
    const target = document.querySelector(".c-talk")!;
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }));
    if (event === "drop") target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    return files.map(({ size }) => size);
  }, [wishes, how] as const);
}

type Part = { type: string; mimeType: string; data: string };
const sentPictures = (chats: ChatStandIn): Part[] => ((chats.sent.at(-1)!.body.input as { parts: Part[] } | undefined)?.parts ?? []).filter(({ type }) => type === "image");
/** What is in the bytes that went out: the size, and the colour in the corner. */
const look = (page: Page, { data, mimeType }: Part) => page.evaluate(async ([text, type]) => {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(text), (one) => one.charCodeAt(0))], { type }));
  const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }), pen = canvas.getContext("2d")!;
  pen.drawImage(bitmap, 0, 0);
  return { width: bitmap.width, height: bitmap.height, corner: [...pen.getImageData(2, 2, 1, 1).data] };
}, [data, mimeType] as const);
/** Whether every small picture on the page has something in it. */
const painted = (page: Page) => page.locator("canvas.c-own").evaluateAll((all) => all.map((one) => {
  const { width, height } = one as HTMLCanvasElement;
  return (one as HTMLCanvasElement).getContext("2d")!.getImageData(width >> 1, height >> 1, 1, 1).data[3] === 255;
}));

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("pictures in a message", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  /** Room for about 130 KB of pictures in one message, unless a test says otherwise. */
  const tight = () => {
    const chats = clinic();
    chats.input = { formats: ["text", "amc-image-input@2"], imageMimeTypes: ["image/png", "image/jpeg"], audioMimeTypes: [], maxParts: 256, maxImages: 8, maxAudios: 0,
      maxTextBytes: 16_384, maxSerializedPartsBytes: 180_000, maxPromptFrameBytes: 262_144, modelSupport: "not-probed" };
    return chats;
  };
  const chat = (run: (look: Chatting) => Promise<void>, more: Parameters<typeof withChat>[2] = {}) => withChat(browser, run, { at: "?chat=new", chats: tight(), ...more });
  /** From now on the page reads a picture only when the test lets it. */
  const slow = (page: Page) => page.evaluate(() => {
    const real = createImageBitmap.bind(window), wait = new Promise<void>((go) => { Object.assign(window, { go }); });
    window.createImageBitmap = (async (...given: Parameters<typeof real>) => { await wait; return real(...given); }) as typeof createImageBitmap;
  });
  const go = (page: Page) => page.evaluate(() => { (window as unknown as { go: () => void }).go(); });

  for (const [width, colorScheme] of [[1440, "dark"], [390, "light"]] as const) test(`a large photo is dropped, gets smaller, goes out and stands in the question: ${width}`, () => chat(async ({ page, chats, trouble }) => {
    await drop(page, [{ name: "door.jpg", width: 4000, height: 3000 }], "over");
    expect(await page.locator("main").getAttribute("data-drop")).toBe("");
    await picture(page, `drop-${width}-${colorScheme}`);
    const [size] = await drop(page, [{ name: "door.jpg", width: 4000, height: 3000 }]);
    expect(size).toBeGreaterThan(400_000);
    await chips(page).getByText(/made smaller: \d+ by \d+/).waitFor();
    expect(await page.locator("main").getAttribute("data-drop")).toBeNull();
    await field(page).fill("What is on it?");
    expect(await painted(page)).toEqual([true]);
    await picture(page, `picture-bar-${width}-${colorScheme}`);
    await page.keyboard.press("Enter");
    await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
    const [one] = sentPictures(chats), shown = await look(page, one!);
    expect(one!.mimeType).toBe("image/jpeg");
    expect(one!.data.length).toBeLessThan(180_000);
    expect(shown.width / shown.height).toBeCloseTo(4 / 3, 1);
    expect(shown.width).toBeGreaterThanOrEqual(700);
    await expect.poll(() => page.locator(".c-you canvas.c-own").count()).toBe(1); // the answer is complete, and the picture is still there
    expect(await painted(page)).toEqual([true]);
    await picture(page, `picture-question-${width}-${colorScheme}`);
    expect(trouble.filter((line) => !line.includes("404"))).toEqual([]);
    await page.reload();
    await page.locator(".c-you").getByText(/^A picture, \d+ KB/).waitFor(); // only the receipt is left
    expect(await page.locator("canvas.c-own").count()).toBe(0);
  }, { options: { viewport: { width, height: 844 }, colorScheme } }));

  test("Move earlier changes the order of the pictures beside the message", () => chat(async ({ page }) => {
    await drop(page, ["first.jpg", "second.jpg"].map(name => ({ name, width: 40, height: 30 })));
    const order = () => chips(page).locator("span").allInnerTexts();
    await expect.poll(order).toEqual(["first.jpg", "second.jpg"]);
    await page.getByText("Review files and message", { exact: true }).click();
    await page.getByRole("button", { name: "Move earlier" }).click();
    await expect.poll(order).toEqual(["second.jpg", "first.jpg"]);
  }, { at: "?chat=new&folder=1", chats: clinic({ folder: true }) }));

  test("a small picture goes out as it is, a see-through one gets a white ground, and one on its side stands upright", () => chat(async ({ page, chats }) => {
    const [size] = await drop(page, [{ name: "small.png", width: 40, height: 30, type: "image/png" }]);
    await chips(page).getByText("small.png").waitFor();
    expect(await chips(page).getByText("made smaller").count()).toBe(0);
    await field(page).fill("One");
    await page.keyboard.press("Enter");
    await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
    const [small] = sentPictures(chats);
    expect(small!.mimeType).toBe("image/png");
    expect(Buffer.from(small!.data, "base64").length).toBe(size);

    await drop(page, [{ name: "clear.webp", width: 60, height: 40, type: "image/webp", clear: true }]); // this AI does not take WebP
    await chips(page).getByText("saved as JPEG").waitFor();
    await drop(page, [{ name: "phone.jpg", width: 3000, height: 2000, onItsSide: true }]);
    await expect.poll(() => chips(page).count()).toBe(2);
    await field(page).fill("Two");
    await page.keyboard.press("Enter");
    await expect.poll(() => chats.sent.length).toBe(2);
    const [clear, phone] = sentPictures(chats), white = await look(page, clear!), upright = await look(page, phone!);
    expect(Math.min(...white.corner)).toBeGreaterThan(250);
    expect(upright.height).toBeGreaterThan(upright.width);
  }));

  test("three large ones fit together, and pressing Enter at once leaves none behind", () => chat(async ({ page, chats }) => {
    await field(page).fill("Compare them");
    await drop(page, ["a", "b", "c"].map((name) => ({ name: `${name}.jpg`, width: 2400, height: 1800 })));
    await page.keyboard.press("Enter");
    await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
    expect(sentPictures(chats)).toHaveLength(3);
    expect(await chips(page).count()).toBe(0);
  }));

  test("two presses while a picture is read send one message", () => chat(async ({ page, chats }) => {
    await slow(page);
    await field(page).fill("What is on it?");
    await drop(page, [{ name: "door.jpg", width: 2400, height: 1800 }]);
    await field(page).press("Enter");
    await field(page).press("Enter");
    await go(page);
    await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
    await page.waitForTimeout(300);
    expect(chats.sent).toHaveLength(1);
    expect(sentPictures(chats)).toHaveLength(1);
  }));

  for (const [what, change] of [
    ["another AI", async (page: Page) => { await page.locator(".c-pill.who").click(); await page.locator("#pop").getByRole("button", { name: /^GPT-5\.5/ }).click(); }],
    ["other words", (page: Page) => page.keyboard.type(" And who")],
    ["another chat", (page: Page) => page.locator(".c-open").first().click()]
  ] as const) test(`a message that waits for its picture does not go out after a change: ${what}`, () => chat(async ({ page, chats }) => {
    await slow(page);
    await field(page).fill("What is on it?");
    await drop(page, [{ name: "door.jpg", width: 2400, height: 1800 }]);
    await field(page).press("Enter");
    await change(page);
    await page.waitForTimeout(300);
    await go(page);
    await page.locator("#toast").getByText("AMC did not send your message.").waitFor();
    expect(chats.sent).toHaveLength(0);
    if (what === "another chat") await page.getByRole("button", { name: "New chat" }).click();
    await expect.poll(() => field(page).inputValue()).toMatch(/^What is on it\?/);
  }, { knows: [CLAUDE, GPT] }));

  test("with room for 5 MB nothing is made smaller", () => {
    const chats = clinic(), wide = { formats: ["text", "amc-image-input@2"], imageMimeTypes: ["image/jpeg"], audioMimeTypes: [], maxParts: 256, maxImages: 8, maxAudios: 0,
      maxTextBytes: 16_384, maxFileBytes: 5_242_880, maxSerializedPartsBytes: 1_048_576, maxPromptFrameBytes: 1_048_576, modelSupport: "not-probed" };
    chats.input = wide;
    return chat(async ({ page }) => {
      await drop(page, [{ name: "door.jpg", width: 1600, height: 1200 }]);
      await chips(page).getByText("door.jpg").waitFor();
      expect(await chips(page).getByText("made smaller").count()).toBe(0);
    }, { chats });
  });

  test("a folder, a ninth picture, a broken one and marked words", () => chat(async ({ page }) => {
    const note = page.locator("#toast");
    await page.evaluate(() => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [new File([""], "work")], items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }] } });
      document.querySelector(".c-talk")!.dispatchEvent(event);
    });
    await note.getByText("Take files, not a folder.").waitFor();
    await drop(page, [{ name: "phone.heic", width: 0, height: 0, type: "image/heic", words: "no picture" }]);
    await note.getByText("This browser cannot open the picture. Save it as JPEG first.").waitFor();
    await drop(page, Array.from({ length: 9 }, (_, at) => ({ name: `${at}.png`, width: 20, height: 20, type: "image/png" })));
    await note.getByText("“8.png” does not go along. 8 pictures are the most for one message.").waitFor();
    expect(await chips(page).count()).toBe(8);
    const taken = await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "words");
      return document.querySelector("#c-in")!.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    expect(taken).toBe(true); // the browser puts marked words into the field by itself
  }));

  test("an AI that cannot see says so, and a text file can be dropped", () => chat(async ({ page }) => {
    await drop(page, [{ name: "door.jpg", width: 200, height: 100 }]);
    await page.locator("#toast").getByText("qwen3:4b cannot see pictures. “door.jpg” does not go along.").waitFor();
    await drop(page, [{ name: "hours.txt", width: 0, height: 0, type: "text/plain", words: "Open until 13:00" }]);
    await chips(page).getByText("hours.txt").waitFor();
  }, { knows: [{ provider: "ollama", model: "qwen3:4b", name: "qwen3:4b", leaves: false, pictures: false }] }));

  test("where nobody can write, a dropped file is not taken and not opened", () => withLook(browser, async ({ page, console: base }) => {
    await page.goto(`${base}/chat`);
    await page.locator(".c-role").waitFor();
    await drop(page, [{ name: "hours.txt", width: 0, height: 0, type: "text/plain", words: "Open until 13:00" }]);
    expect(await page.locator("main").getAttribute("data-drop")).toBeNull();
    expect(await page.locator(".c-files li").count()).toBe(0);
    const left = await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(["words"], "hours.txt"));
      return document.querySelector(".c-talk")!.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    expect(left).toBe(false); // the browser does not open it
  }, {}, { chat: clinic({ role: "VIEWER" }), me: { userId: "viewer", username: "viewer", roles: ["VIEWER"] } }));

  test("changing the AI in Task settings turns a waiting PDF into words", () => {
    const chats = clinic({ folder: true, pdfWords: true, settings: new SettingsStandIn({ values: { "look.depth": "pro" } }) });
    chats.instead = name => name === "native-tasks/pdf-words"
      ? { status: 200, body: { ok: true, data: { pages: 1, read: 1, text: "Open at nine." } } } : undefined;
    return chat(async ({ page }) => {
      const reads = () => chats.sent.filter(one => one.path.endsWith("/pdf-words"));
      await field(page).fill("Read this");
      await drop(page, [{ name: "hours.pdf", type: "application/pdf", words: "%PDF-1.7", width: 0, height: 0 }]);
      await page.getByText(/The AI reads each page as words and as a picture/).waitFor();
      expect(reads()).toHaveLength(0);
      await page.locator("#nativeTaskSettingsMore summary").click();
      await page.locator("#nativeTaskProvider").selectOption("ollama");
      await chips(page).getByText("1 page. Only its words go along").waitFor();
      expect(await page.getByText(/The AI reads each page as words and as a picture/).count()).toBe(0);
      await page.getByText("Read what the AI gets from hours.pdf").click();
      await page.locator(".c-bar").getByText("Open at nine.", { exact: true }).waitFor();
      expect(await field(page).inputValue()).toBe("Read this");
      expect(reads()).toMatchObject([{ body: { data: btoa("%PDF-1.7") } }]);
    }, { at: "?chat=new&folder=1", chats, knows: [CLAUDE], options: { viewport: { width: 1440, height: 900 } } });
  });

  test("sending a scan sends both pictures and clears the note beside them", () =>
    chat(async ({ page, chats }) => {
      const jpeg = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]!);
      chats.instead = name => name === "native-tasks/pdf-words"
        ? { status: 200, body: { ok: true, data: { pages: 2, read: 2, pictures: [jpeg, jpeg] } } } : undefined;
      await drop(page, [{ name: "scan.pdf", type: "application/pdf", words: "%PDF-1.7", width: 0, height: 0 }]);
      const note = page.locator(".c-bar").getByText("“scan.pdf” holds no words, so its pages go along as pictures.");
      await note.waitFor();
      expect(await chips(page).count()).toBe(2);
      await field(page).fill("Read these pages");
      await field(page).press("Enter");
      await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
      expect(sentPictures(chats)).toEqual([0, 1].map(() => ({ type: "image", mimeType: "image/jpeg", data: jpeg })));
      expect(await note.count()).toBe(0);
      expect(await chips(page).count()).toBe(0);
    }, { chats: clinic({ pdfWords: true }), knows: [{ ...GPT, model: "gpt-4.1", name: "GPT-4.1" }], options: { viewport: { width: 1440, height: 900 } } }));
});
