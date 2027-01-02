import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { caseFacts, readCaseFile } from "../scripts/browser-case-reader.mjs";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

test("North Clinic stops, waits for the reviewed yes and produces a checkable example in its own home", async () => {
  clearAgentMarkersForTest();
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const path = "/api/v1/a4/examples", body = { starterId: "north-clinic", clientRequestId: randomUUID() };
    expect((await f.request(path, { body: { ...body, path: "other" } })).status).toBe(400);
    expect((await f.request(path, { body, headers: { forwarded: "for=127.0.0.1" } })).status).toBe(403);
    const start = await f.request(path, { body });
    expect(start.status, start.body.code).toBe(201);
    const id = String(start.body.data.id), run = path + "/" + id;
    const folder = join(process.env.AMC_HOME!, "examples", id, "clinic"), file = join(folder, "letter.txt");
    expect(start.body.data).toMatchObject({ state: "stopped", example: true, revision: 1, message: "Made-up data. No AI ran." });
    expect((await f.request(path, { body })).body.data.id).toBe(id);
    expect(existsSync(file)).toBe(false);
    expect((await f.request(run, { identity: "other" })).status).toBe(403);
    expect((await f.request(run + "/file")).status).toBe(409);
    const resume = { expectedRevision: 1, clientRequestId: randomUUID(), reason: "Checked the draft." };
    expect((await f.request(run + "/continue", { body: { ...resume, expectedRevision: 2 } })).status).toBe(409);
    const waiting = await f.request(run + "/continue", { body: resume });
    expect((await f.request(run + "/continue", { body: resume })).body.data).toEqual(waiting.body.data);
    expect(waiting.body.data?.state, waiting.body.code).toBe("waiting");
    const question = run + "/approvals/requests/" + String(waiting.body.data.approvalRequestId);
    const view = (await f.request(question + "/view")).body.data;
    expect(view).toMatchObject({ before: null, path: "letter.txt", after: expect.stringContaining("North Clinic") });
    const decide = (expectedRequestDigestSha256: string) => f.request(question + "/decide", {
      body: { decision: "APPROVE_EXECUTE", reason: "Checked.", expectedRequestDigestSha256 } });
    expect((await decide("0".repeat(64))).status).toBe(409);
    expect(existsSync(file)).toBe(false);
    const sealed = await decide(String(view.requestDigestSha256));
    expect(sealed.body.data?.state, sealed.body.code).toBe("sealed");
    expect(readFileSync(file, "utf8")).toBe(view.after);
    expect(existsSync(join(f.workspace, "letter.txt"))).toBe(false);
    const download = await fetch(f.base + run + "/file", { headers: { cookie: f.identities.owner!.cookie } });
    expect(download.status).toBe(200);
    const blob = await download.blob();
    const result = await readCaseFile(blob, String(sealed.body.data.checkCode));
    expect(result.checked, result.message).toBeDefined();
    expect(caseFacts(result.checked!)[0]?.[0]).toBe("Made-up data");
    expect(JSON.stringify(caseFacts(result.checked!))).toContain("Made-up data. No AI ran.");
    const copy = new File([blob], "ordinary.amcaudit");
    expect((await readCaseFile(copy, String(sealed.body.data.checkCode))).checked).toBeDefined();
    expect((await readCaseFile(copy.slice(0, -32), String(sealed.body.data.checkCode))).checked).toBeUndefined();
    const remove = () => f.request(run, { method: "DELETE", body: { expectedRevision: 3 } });
    writeFileSync(join(folder, "foreign"), "keep");
    expect((await remove()).status).toBe(409);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(join(folder, "foreign"), "utf8")).toBe("keep");
    unlinkSync(join(folder, "foreign"));
    symlinkSync(f.workspace, join(folder, "link"));
    expect((await remove()).status).toBe(409);
    unlinkSync(join(folder, "link"));
    expect((await remove()).body.data).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
    expect((await remove()).status).toBe(404);
    expect(existsSync(f.workspace)).toBe(true);

    for (const decision of ["DENY", "APPROVE_SIMULATE"]) {
      const second = await f.request(path, { body: { ...body, clientRequestId: randomUUID() } });
      const otherId = String(second.body.data.id), other = path + "/" + otherId;
      const pending = await f.request(other + "/continue", { body: resume });
      const request = other + "/approvals/requests/" + String(pending.body.data.approvalRequestId);
      const digest = (await f.request(request + "/view")).body.data.requestDigestSha256;
      const no = await f.request(request + "/decide", { body: { decision, reason: "Check only.", expectedRequestDigestSha256: digest } });
      expect(no.body.data?.state, no.body.code).toBe("refused");
      expect(existsSync(join(process.env.AMC_HOME!, "examples", otherId, "clinic", "letter.txt"))).toBe(false);
      expect((await f.request(other + "/file")).status).toBe(409);
    }

    // Nobody answers. The example ends by itself, before its question ends, and the next one can start.
    const timers = vi.spyOn(globalThis, "setTimeout");
    const third = await f.request(path, { body: { ...body, clientRequestId: randomUUID() } });
    const left = path + "/" + String(third.body.data.id);
    expect((await f.request(path, { body: { ...body, clientRequestId: randomUUID() } })).body.data?.id, "the example that waits").toBe(third.body.data.id);
    const end = timers.mock.calls.filter(([, ms]) => ms === 600_000).at(-1)?.[0] as (() => void) | undefined;
    timers.mockRestore();
    end?.();
    await expect.poll(async () => (await f.request(left)).body.data?.state, { timeout: 20_000 }).toBe("refused");
    expect((await f.request(left + "/continue", { body: { ...resume, expectedRevision: 2 } })).status).toBe(409);
    expect((await f.request(left, { method: "DELETE", body: { expectedRevision: 2 } })).body.data).toEqual({ removed: true });
  } finally { await f.close(); }
}, 240_000);
