import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "@playwright/test";
import { expect } from "vitest";
import { sha256Hex } from "../../src/utils/hash.js";

type Downloaded = { code: string; evidence: Buffer; text: Buffer; rules?: Buffer };

export async function checkDraftFiles(page: Page, browser: Browser, root: string, checked: readonly [boolean, boolean] = [false, false]) {
  const { expect: check } = await import("@playwright/test");
  await page.getByText("See the records", { exact: true }).click();
  const saved: Downloaded[] = [];
  for (const i of [1, 2]) {
    const button = page.getByRole("button", { name: "Save draft " + i + " as text" });
    await check(button).toBeVisible();
    const [reply] = await Promise.all([page.waitForEvent("download"), button.click()]);
    const [proof] = await Promise.all([page.waitForEvent("download"),
      page.getByRole("button", { name: "Save evidence for draft " + i }).click()]);
    const text = await readFile(await reply.path());
    const evidence = await readFile(await proof.path());
    const code = await page.getByLabel("Check code for draft " + i).inputValue();
    expect(code).toMatch(/^AMC1-[a-f0-9]{64}-[a-f0-9]{64}$/);
    expect(proof.suggestedFilename()).toBe("AMC-run-" + code.slice(-12) + ".json");
    expect(reply.suggestedFilename()).toBe("AMC-draft-" + i + ".txt");
    const payload = JSON.parse(Buffer.from(JSON.parse(evidence.toString()).envelope.payload, "base64").toString());
    expect(payload.replies).toEqual([sha256Hex(text)]);
    let rules: Buffer | undefined;
    if (checked[i - 1]) {
      const { verifyRunCode, verifyReplyCheck } = await import("../../src/attest/runManifestVerification.js");
      const { run, key } = verifyRunCode(JSON.parse(evidence.toString()), code);
      expect(run.trial).not.toHaveProperty("replyTextBlock");
      expect(verifyReplyCheck(run, key)).toMatchObject({ textDigest: sha256Hex(text) });
      const [ruleFile] = await Promise.all([page.waitForEvent("download"),
        page.getByRole("button", { name: "Save checks for draft " + i }).click()]);
      expect(ruleFile.suggestedFilename()).toBe("AMC-checks-" + code.slice(-12) + ".json");
      rules = await readFile(await ruleFile.path());
      expect(sha256Hex(rules)).toBe(run.trial!.check!.setup.checksDigest);
    } else {
      expect(payload.trial.replyTextBlock).toBe(0);
      expect(payload.trial.check).toBeUndefined();
      await check(page.getByRole("button", { name: "Save checks for draft " + i })).toHaveCount(0);
    }
    saved.push({ code, evidence, text, rules });
  }
  const [checker] = await Promise.all([page.waitForEvent("download"),
    page.getByRole("link", { name: "Download offline checker" }).click()]);
  const path = join(root, "check-both-drafts.html");
  await checker.saveAs(path);
  const context = await browser.newContext({ serviceWorkers: "block", offline: browser.browserType().name() !== "webkit" });
  try {
    const errors: string[] = [];
    await context.route(/^https?:/, route => route.abort("blockedbyclient"));
    const offline = await context.newPage();
    offline.on("pageerror", e => errors.push(e.message));
    offline.on("request", r => { if (r.url().startsWith("http")) errors.push(r.url()); });
    await offline.goto(pathToFileURL(path).href);
    const reply = offline.getByLabel("Reply text file");
    const code = offline.getByLabel("Run check code");
    const checkRun = () => offline.getByRole("button", { name: "Check the file" }).click();
    const result = offline.locator("#replyResult");
    const select = (buffer: Buffer) => reply.setInputFiles({ name: "review.txt", buffer, mimeType: "text/plain" });
    await check(reply).toBeHidden();
    for (const [i, row] of saved.entries()) {
      await offline.getByLabel("Evidence file").setInputFiles({ name: "run.json", mimeType: "application/json", buffer: row.evidence });
      await code.fill(row.code);
      await checkRun();
      await check(offline.locator("#status")).toContainText("Signature and run match");
      await offline.getByText("Check a reply file", { exact: true }).click();
      await select(row.text);
      await check(result).toContainText(row.rules ? "This file matches the text AMC checked" : "This file matches the single reply in the signed record");
      if (row.rules) {
        const input = offline.getByLabel("Text checks file");
        const replay = offline.locator("#rulesResult");
        const checkRules = (buffer: Buffer) => input.setInputFiles({ name: "rules.json", mimeType: "application/json", buffer });
        await checkRules(row.rules);
        const count = Object.keys(JSON.parse(row.rules.toString())).length;
        await check(replay).toContainText(count === 1 ? "Rechecked 1 rule" : "Rechecked all " + count + " rules");
        await check(replay).toContainText(i ? "Record A" : "Record B");
        await check(replay.locator("img")).toHaveCount(0);
        await checkRules(saved[1 - i]!.rules ?? Buffer.concat([row.rules, Buffer.from(" ")]));
        await check(replay).toContainText("Cannot reproduce");
        await check(replay).not.toContainText("Rechecked");
        await checkRules(row.rules);
        await check(replay).toContainText("Rechecked");
      } else await check(offline.locator("#rulesFile")).toBeHidden();
      if (!i && process.env.AMC_TRIAL_SHOTS)
        await offline.screenshot({ path: join(process.env.AMC_TRIAL_SHOTS, "05-reply-file.png"), fullPage: true });
      const other = saved[1 - i]!.text;
      if (!other.equals(row.text)) {
        await select(other);
        await check(result).toContainText("Different text");
      }
      await select(Buffer.concat([row.text, Buffer.from("\r\n")]));
      await check(offline.locator("#rulesResult")).toBeEmpty();
      await check(offline.locator("#rulesFile")).toBeHidden();
      await check(result).toContainText("Different text");
      for (const bad of [Buffer.alloc(0), Buffer.alloc(65537, 65), Buffer.from([0xff]), Buffer.from([0]), Buffer.from([0xef, 0xbb, 0xbf, 65]),
        Buffer.from("draft\u202e01")]) {
        await select(bad);
        await check(result).toContainText("Cannot check this file");
        await check(result).not.toContainText("matches");
      }
      await select(row.text);
      await check(result).toContainText(row.rules ? "This file matches the text AMC checked" : "This file matches the single reply in the signed record");
      await code.fill(saved[1 - i]!.code);
      await check(reply).toBeHidden();
      await check(result).toBeEmpty();
      await checkRun();
      await check(offline.locator("#status")).toContainText("The code does not fit this file.");
      await check(reply).toBeHidden();
    }
    // With a fresh test key, emulate a real older record and an invalid text index.
    const { ed25519Signer, signDsse } = await import("../../src/attest/dsse.js");
    const { runCheckCode, verifyRunCode } = await import("../../src/attest/runManifestVerification.js");
    const { generateKeyPairSync } = await import("node:crypto");
    const { default: jcs } = await import("canonicalize");
    const signer = ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    const file = JSON.parse(saved[0]!.evidence.toString());
    const payload = JSON.parse(Buffer.from(file.envelope.payload, "base64").toString());
    delete payload.trial.replyTextBlock;
    delete payload.trial.check; // A legacy fixture predates both ways to identify the reply text.
    for (const valid of [true, false]) {
      if (!valid) payload.trial.replyTextBlock = payload.replies.length;
      const envelope = signDsse(file.envelope.payloadType, Buffer.from(jcs(payload)!), signer);
      const record = { ...file, envelope, publicKeyPem: signer.publicKeyPem };
      const pin = runCheckCode(signer.keyid, envelope.payload);
      await offline.getByLabel("Evidence file").setInputFiles({ name: "legacy.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(record)) });
      await code.fill(pin);
      await checkRun();
      if (valid) {
        expect(verifyRunCode(record, pin).run.trial?.replyTextBlock).toBeUndefined();
        await check(offline.locator("#status")).toContainText("Signature and run match");
        await check(offline.locator("#replyLimit")).toBeVisible();
      } else {
        expect(() => verifyRunCode(record, pin)).toThrow();
        await check(offline.locator("#status")).toContainText("could not be verified");
      }
      await check(offline.locator("#replyFile")).toBeHidden();
      await check(result).toBeEmpty();
    }
    expect(errors).toEqual([]);
  } finally { await context.close(); }
}
