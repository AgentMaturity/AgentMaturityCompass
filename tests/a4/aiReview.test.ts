import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { activeUserRecord, createSession } from "../../src/auth/authApi.js";
import { compareProvider } from "../../src/residency/checkEgress.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { aiReviewWorkspace } from "./aiReviewFixture.js";
import { requestId } from "./a4Harness.js";

afterEach(cleanupGovernanceFixtures);
const list = "/api/v1/policy/allowed-ais";
const local = { provider: "ollama", jurisdiction: "US" };
const foreign = { provider: "anthropic", jurisdiction: "DE", basis: { kind: "contract", reference: "Schedule B", reviewedBy: "Lee" } };
type Person = { userId: string };
type Reply = {
  code?: string;
  data: { registrySha256: string; waiting: { approvalRequestId: string }; ais: object[] };
  requestBindingDigestSha256: string;
  request: { intentId: string };
};

test("two other people approve the exact AI list across a Studio restart, once only", async () => {
  const { workspace, alice, bob, audrey } = aiReviewWorkspace();
  const start = () => startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: requestId() });
  let server = await start();
  const send = async (who: Person, url: string, body?: object, expected = 200) => {
    const session = createSession({ workspace, user: activeUserRecord(workspace, who.userId)! });
    const reply = await fetch(server.url + url, { method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", origin: server.url, cookie: "amc_session=" + session.token,
        [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload) },
      body: JSON.stringify(body) });
    const result = await reply.json() as Reply;
    expect(reply.status, url + " " + result.code).toBe(expected);
    return result;
  };
  const ask = (expectedRegistrySha256: string, ais: object[]) => ({ expectedRegistrySha256, ais, clientRequestId: requestId() });
  const review = (id: string) => "/approvals/requests/" + id;
  const finish = (approvalRequestId: string, expectedRegistrySha256: string) => ({ approvalRequestId, expectedRegistrySha256, clientRequestId: requestId() });
  const vote = async (person: Person, id: string, decision = "APPROVE_EXECUTE", status = 200) => {
    const record = await send(person, review(id));
    return send(person, review(id) + "/decide", { decision, reason: "Check the place", expectedRequestDigestSha256: record.requestBindingDigestSha256 }, status);
  };
  try {
    const first = (await send(alice, list)).data;
    expect(first).toMatchObject({ needsYes: true, waiting: null, canChange: true });
    const body = ask(first.registrySha256, [foreign, local]);
    const opened = (await send(alice, list, body, 202)).data;
    const id = opened.waiting.approvalRequestId;
    expect(opened).toMatchObject({ ais: [], registrySha256: first.registrySha256, waiting: { askedBy: "alice", status: "PENDING", yes: 0, needed: 2 } });
    expect(compareProvider(workspace, "anthropic")).toBe(false);
    expect((await send(alice, list, body, 202)).data.waiting.approvalRequestId).toBe(id);
    expect((await send(alice, list, ask(first.registrySha256, [local]), 409)).code).toBe("AI_REVIEW_OPEN");
    const publish = finish(id, first.registrySha256);
    await send(alice, list, { ...publish, ais: [local] }, 400);
    await vote(alice, id, "APPROVE_EXECUTE", 403);
    expect(await send(bob, review(id))).toMatchObject({ call: { approveHere: true, title: "Allow Anthropic, Ollama for every agent here" } });
    expect(await send(bob, "/api/v1/console/waiting")).toMatchObject({ data: { items: expect.arrayContaining([
      expect.objectContaining({ id, kind: "call", you: "decide", summary: "Allow Anthropic, Ollama for every agent here" })
    ]) } });
    await vote(bob, id);
    expect((await send(alice, list)).data.waiting).toMatchObject({ yes: 1 });
    await send(alice, list, publish, 409);
    await server.close();
    server = await start();
    await vote(audrey, id);
    expect((await send(alice, list)).data.waiting).toMatchObject({ status: "QUORUM_MET", yes: 2 });
    await send(audrey, list, publish, 403);
    const applied = (await send(alice, list, publish)).data;
    expect(applied.waiting).toBeNull();
    expect(applied.ais[0]).toMatchObject({ reference: "Schedule B", reviewedBy: "Lee" });
    expect((await send(audrey, list)).data.ais[0]).not.toHaveProperty("reference");
    expect(compareProvider(workspace, "anthropic")).toBe(true);
    await send(alice, list, finish(id, applied.registrySha256), 409);
    const revise = () => ask(applied.registrySha256, [{ ...foreign, basis: { ...foreign.basis, reviewedBy: "Adi" } }]);
    const no = (await send(alice, list, revise(), 202)).data.waiting.approvalRequestId;
    expect(await send(bob, review(no))).toMatchObject({ call: { title: "Change where Anthropic may answer" } });
    await vote(audrey, no);
    await vote(bob, no, "DENY");
    expect((await send(alice, list)).data.waiting).toMatchObject({ status: "DENIED", yes: 1, note: "Check the place" });
    await send(alice, list, finish(no, applied.registrySha256), 409);
    const stale = (await send(alice, list, revise(), 202)).data.waiting.approvalRequestId;
    await vote(bob, stale);
    await vote(audrey, stale);
    const narrower = (await send(alice, list, ask(applied.registrySha256, [foreign]))).data;
    expect(narrower.waiting).toBeNull();
    expect(compareProvider(workspace, "ollama")).toBe(false);
    expect((await send(alice, list, finish(stale, narrower.registrySha256), 409)).code).toBe("AI_LIST_CHANGED");
    const pending = (await send(alice, list, ask(narrower.registrySha256, [local]), 202)).data.waiting.approvalRequestId;
    const empty = (await send(alice, list, ask(narrower.registrySha256, []))).data;
    expect(empty.waiting).toBeNull();
    expect(await send(bob, review(pending))).toMatchObject({ status: "CANCELLED" });
    const broken = (await send(alice, list, ask(empty.registrySha256, [local]), 202)).data.waiting.approvalRequestId;
    const record = await send(bob, review(broken));
    const file = join(workspace, ".amc/residency", record.request.intentId + ".json");
    const bytes = readFileSync(file, "utf8");
    writeFileSync(file, bytes.replace("ollama", "openai"));
    expect(await send(bob, review(broken))).toMatchObject({ call: { approveHere: false } });
    await vote(bob, broken, "APPROVE_EXECUTE", 409);
    writeFileSync(file, bytes);
    await vote(bob, broken);
    await vote(audrey, broken);
    writeFileSync(file, bytes.replace("ollama", "openai"));
    expect((await send(alice, list)).data.waiting).toBeNull();
    await send(alice, list, finish(broken, empty.registrySha256), 409);
    expect(compareProvider(workspace, "ollama")).toBe(false);
    expect((await send(alice, list)).data.ais).toEqual([]);
  } finally { await server.close(); }
}, 600_000);
