import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { ensureFirstPerson } from "../../src/auth/firstPerson.js";
import { createSessionAsync, verifyTrackedSessionToken } from "../../src/auth/authApi.js";
import { forEachSessionRecord } from "../../src/auth/sessionRecords.js";
import { issueStartCode, startPerson } from "../../src/auth/startCodes.js";
import { directChatPerson, directChatSession } from "../../src/studio/chatDraft.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import { mayStartHere, sameLinuxUser, startLink } from "../../src/studio/startLink.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;

test("only an established peer on this connection can disqualify the local user", () => {
  const row = "0: 0100007F:ABCD 0100007F:BCDE 01 0 0 0 502";
  expect(sameLinuxUser(row, 0xabcd, 0xbcde, 501)).toBe(false);
  expect(sameLinuxUser(row, 0xabcd, 0xbcde, 502)).toBe(true);
  expect(sameLinuxUser(row, 0xbcde, 0xabcd, 501)).toBe(true);
  expect(sameLinuxUser(row.replace(" 01 ", " 06 "), 0xabcd, 0xbcde, 501)).toBe(true);
});

test("a direct local person can use the link once, and a refused request never gets a session cookie", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "start-direct-"));
  clearAgentMarkersForTest();
  for (const key of ["CI", "GITHUB_ACTIONS", "AMC_HOST_DIR", "AMC_NO_SIGN"]) vi.stubEnv(key, undefined);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.json"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  await ensureFirstPerson(workspace);
  const service = createNativeTaskService({ workspace });
  const admissionActor = { isAdmin: false, userId: "writer", nativeCsrfToken: randomUUID() };
  const identity = { ...admissionActor, roles: new Set(["OPERATOR"]), username: "writer", agentId: null, sessionAuthSource: "LOCAL_USER" as const };
  const native = { service, admissionActor, nativeCsrfToken: identity.nativeCsrfToken, currentAuth: () => identity,
    principalId: "session:LOCAL_USER:writer", demo: false, executionAllowed: () => true };
  // What the server answers when it asks again whether this person may still start. Empty: yes.
  const permission: boolean[] = [];
  const server = createServer(async (req, res) => {
    const person = directChatPerson(req, native);
    const rejected = [
      directChatSession(req), directChatSession(req, { ...native, demo: true }),
      directChatSession(req, { ...native, principalId: "other" }),
      ...[{ isAdmin: true }, { agentId: "agent" }, { userId: "local-demo" }, { nativeCsrfToken: null }, { roles: new Set(["VIEWER"]) }]
        .map(change => directChatSession(req, { ...native, currentAuth: () => ({ ...identity, ...change }) }))
    ];
    const read = async () => {
      let text = "";
      for await (const chunk of req) text += String(chunk);
      return text;
    };
    const result = await startLink(workspace, req, res, read, () => person && !rejected.some(Boolean) && (permission.shift() ?? true));
    res.end(JSON.stringify(result));
  });
  try {
    expect(mayStartHere({ workspace, host: "127.0.0.1" })).toBe(true);
    expect(mayStartHere({ workspace, host: "127.0.0.1", trustedProxyHops: 1 })).toBe(false);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const origin = "http://127.0.0.1:" + address.port;
    const code = await issueStartCode(workspace, "chat");
    const post = (extra: object, body = JSON.stringify({ code })) => fetch(origin, {
      method: "POST", headers: { origin, "content-type": "application/json; charset=utf-8", ...extra }, body });
    async function refused(response: Response) {
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await response.json()).toBeNull();
    }
    for (const extra of [{ forwarded: "local" }, { "x-forwarded-host": "proxy.invalid" },
      { "content-type": "text/plain" }, { origin: "http://other.invalid" }, { "sec-fetch-site": "cross-site" }]) {
      await refused(await post(extra));
    }
    await refused(await post({}, "{"));
    const response = await post({ "sec-fetch-site": "same-origin" });
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.has("set-cookie")).toBe(true);
    await refused(await post({}));

    // Someone who is signed in already keeps that sign-in. The link is used up all the same.
    const { token } = await createSessionAsync({ workspace, user: startPerson(workspace, "chat")! });
    const again = JSON.stringify({ code: await issueStartCode(workspace, "chat") });
    const kept = await post({ cookie: "amc_session=" + token }, again);
    expect(await kept.json()).toEqual({ ok: true, kept: true });
    expect(kept.headers.has("set-cookie")).toBe(false);
    expect(verifyTrackedSessionToken({ workspace, token }).ok).toBe(true);
    await refused(await post({}, again));

    // Permission can end while AMC signs the new session. Then that session must not stay usable.
    const states = () => {
      const open: string[] = [], ended: string[] = [];
      forEachSessionRecord(workspace, (_path, record) => { (record.revoked ? ended : open).push(record.sessionId); });
      return { open, ended };
    };
    const late = JSON.stringify({ code: await issueStartCode(workspace, "chat") });
    const before = states();
    permission.push(true, true, false);
    await refused(await post({}, late));
    expect(permission).toEqual([]);
    expect(states().open.sort()).toEqual(before.open.sort());
    expect(states().ended).toHaveLength(before.ended.length + 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.close();
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(workspace, { recursive: true, force: true });
  }
}, LOADED_MS);
