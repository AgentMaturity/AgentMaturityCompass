import { expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, pageIsThere } from "./standIn.js";
import { failedReads, fits, mineBrowser } from "./mineBrowser.js";

pageIsThere("bring");
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  failedReads("bring");
  mineBrowser("Choose a copy, inspect it, take it back and bring one pasted line", async ({ page, console: base }) => {
    const items = Array.from({ length: 1003 }, (_, i) => ({ name: "Note " + i, id: String(i), kind: "skill", size: 42 }));
    const previews: string[][] = [], requests: string[] = [];
    const undo = "a".repeat(32);
    await page.route("**/api/v1/bring**", async route => {
      const req = route.request(), step = new URL(req.url()).pathname.split("/").at(-1);
      const send = (data: unknown) => route.fulfill({ json: { ok: true, data } });
      if (step === "bring") return send({ found: [{ id: "codex", name: "Codex", items, stays: [{ what: "Sign-ins", why: "Stay here." }],
        asks: "Codex asks each address.", asked: requests.includes("codex") }] });
      const body = req.postDataJSON() as { items: string[]; digest: string; undo: string };
      expect(req.headers()["x-amc-native-csrf"]).toBe("stand-in");
      if (step === "codex") { requests.push("codex"); return send({ tools: 2 }); }
      if (step === "preview") {
        previews.push(body.items);
        return send({ from: "codex", digest: String(previews.length).repeat(64), stays: [],
          items: body.items.map(id => ({ ...items[Number(id)], text: "Read <img>", lines: [], comes: true, why: null,
            changed: [], files: [], needsKey: [], warnings: ["Read this first."], leftOut: [] })) });
      }
      if (step === "apply") {
        requests.push("apply");
        expect(body).toEqual({ from: "codex", items: ["0"], digest: "1".repeat(64) });
        return send({ brought: 1, of: 1, left: [], lines: [], undo, stays: [] });
      }
      if (step === "undo") {
        expect(body.undo).toBe(undo);
        requests.push("undo");
        return send({ takenBack: 1, of: 1, left: [], kept: "Copies" });
      }
      return send({ lines: [{ text: "Keep it short.", kind: "answers", holds: [], unsure: true, tooLong: false }], leftOut: [] });
    });
    const about = { lines: [], noticed: [], on: true, allowed: true, damaged: false, reason: null, companies: [], hiddenFrom: [],
      limits: { lines: 24, lineCharacters: 160, onCharacters: 1500 }, work: {}, order: [], goesAlong: null };
    await page.route("**/api/v1/about-you**", async route => {
      if (route.request().method() === "GET") return route.fulfill({ json: { ok: true, data: about } });
      requests.push("lines");
      expect(route.request().postDataJSON()).toEqual({ from: "brought", lines: [{ kind: "answers", text: "Keep it short." }] });
      const id = "b".repeat(32);
      return route.fulfill({ json: { ok: true, data: { ...about, added: [id], lines: [{ id, text: "Keep it short.", kind: "answers",
        on: true, from: "brought", number: 1, because: null, assistant: null, at: new Date().toISOString() }] } } });
    });
    await page.goto(base + "/bring");
    await page.getByText("Showing 1 to 40 of 1003").waitFor();
    await fits(page);
    await page.getByText("Next", { exact: true }).click();
    await page.getByText("Previous", { exact: true }).click();
    await page.locator(".n-it summary").first().click();
    await page.getByRole("checkbox").first().press("Space");
    await page.locator("[data-act=n-copy]").click();
    expect(await page.locator("dialog pre").textContent()).toBe("Read <img>");
    await page.getByText("Copy now").click();
    await page.getByText("Copied 1 of 1.").waitFor();
    await page.locator("[data-act=n-back]").click();
    await page.locator("dialog [data-act=n-undo]").click();
    await page.getByText("Took back 1 of 1.").waitFor();
    expect(previews.flat()).toEqual(items.map(item => item.id));
    await page.getByText("Codex asks each address.").waitFor();
    await page.getByText("Ask Codex for its tool programs").click();
    await page.locator("#toast").getByText("Codex named 2 tool programs.").waitFor();
    await page.getByText("Ask Codex again").waitFor();
    await page.locator('.n-door[data-val="paste"]').click();
    await page.locator("#n-answer").fill("Keep it short.");
    await page.getByText("Show me the lines").click();
    await page.getByText("The other assistant was guessing.").waitFor();
    expect(await page.getByRole("checkbox").isChecked()).toBe(false);
    await page.getByRole("checkbox").click();
    await page.getByText("Copy 1 line").click();
    await page.getByText("Copy now").click();
    await page.getByText("1 new line in About you.").waitFor();
    expect(requests).toEqual(["apply", "undo", "codex", "lines"]);
  });
  test("Studio previews the pasted answer without preselecting anything", { timeout: BUSY_MAC }, () => withStudio(async (page, base) => {
    await page.goto(base + "/console/bring");
    await page.locator('.n-door[data-val="paste"]').click();
    await page.locator("#n-answer").fill("Use plain words.");
    await page.getByText("Show me the lines").click();
    await page.getByRole("checkbox").waitFor();
    expect(await page.getByRole("checkbox").isChecked()).toBe(false);
  }));
}
