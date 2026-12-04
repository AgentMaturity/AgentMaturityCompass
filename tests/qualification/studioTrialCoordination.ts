import { spawn } from "node:child_process";
import { cpSync, existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import {
  activeUserRecord,
  addUser,
  initUsersConfig,
  createSession,
  verifyTrackedSessionToken,
} from "../../src/auth/authApi.js";
import { nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
function trialUser(
  workspace: string,
  username: string,
  roles: ("OWNER" | "OPERATOR" | "AUDITOR")[]
) {
  if (!existsSync(join(workspace, ".amc", "users.yaml")))
    initUsersConfig({
      workspace,
      username: "test-coordinator-initial-owner",
      password: "test-initial-owner-password",
    });
  const user = addUser({
    workspace,
    username,
    roles,
    password: "test-" + username + "-password",
  });
  return {
    userId: user.userId,
    token: createSession({ workspace, user }).token,
  };
}

// Request credentials are delivered through stdin. Each client owns a different process and socket.
async function client(
  url: string,
  headers: Record<string, string>,
  body: unknown
) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./studioTrialClient.mjs", import.meta.url))],
    { stdio: ["pipe", "pipe", "pipe"] }
  );
  let output = "",
    errors = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (errors += chunk));
  const result = new Promise<{
    status: number;
    value: { report?: { runId?: string }; error?: string };
  }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      try {
        if (code !== 0) throw Error(errors || "Client disconnected");
        resolve(JSON.parse(output));
      } catch (error) {
        reject(error);
      }
    });
  });
  child.stdin.end(JSON.stringify({ url, headers, body }));
  return { child, result };
}

export async function qualifyTrialClients(input: {
  workspace: string;
  experimentId: string;
  started: Promise<void>;
  release: () => void;
  dispatches: () => number;
}) {
  const { workspace } = input;
  const owner = trialUser(workspace, "trial-coordinate-owner", ["OWNER"]);
  const operator = trialUser(workspace, "trial-coordinate-operator", [
    "OPERATOR",
  ]);
  const auditor = trialUser(workspace, "trial-coordinate-auditor", ["AUDITOR"]);
  const server = await startStudioApiServer({
    workspace,
    port: 0,
    host: "127.0.0.1",
    token: "stub-test-coordinator-admin",
  });
  const secondToken = createSession({
    workspace,
    user: activeUserRecord(workspace, owner.userId)!,
  }).token;
  function headers(user: typeof owner, token = user.token) {
    const verified = verifyTrackedSessionToken({ workspace, token });
    if (!verified.payload) throw Error("Invalid fixture session");
    return {
      cookie: "amc_session=" + token,
      origin: server.url,
      "content-type": "application/json",
      "x-amc-native-intent": "task-workspace-v1",
      "x-amc-native-csrf": nativeCsrfTokenForSession(verified.payload),
    };
  }
  const plan = {
    agentId: "default",
    mode: "supervise",
    executeTrials: { resumeKey: "support-experiment", providerId: "stub" },
  };
  const url = server.url + "/experiments/" + input.experimentId + "/run";
  const send = async (body: unknown, auth = headers(owner)) => {
    const r = await fetch(url, {
      method: "POST",
      headers: auth,
      body: JSON.stringify(body),
    });
    return { status: r.status, value: await r.json() };
  };
  try {
    expect((await send(plan, headers(auditor))).status).toBe(403);
    expect(
      (await send(plan, { ...headers(owner), "x-amc-native-csrf": "wrong" }))
        .status
    ).toBe(403);
    expect(
      (
        await send({
          ...plan,
          executeTrials: { ...plan.executeTrials, budgetFile: "relative-file" },
        })
      ).status
    ).toBe(400);
    expect((await send({ ...plan, resumeKey: "wrong-place" })).status).toBe(
      400
    );
    for (const legacyShape of [
      { candidateWindow: "7d" },
      { executeTrials: { providerId: "stub" } },
    ]) {
      expect(
        (await send({ ...legacyShape, resumeKey: "wrong-place" })).status
      ).toBe(400);
    }
    for (const fields of [
      '"executeTrials":{"resumeKey":"requested","providerId":"stub"},"executeTrials":{"providerId":"stub"}',
      '"executeTrials":{"providerId":"stub"},"executeTrials":{"resumeKey":"requested","providerId":"stub"}',
    ]) {
      const malformed = await fetch(url, {
        method: "POST",
        headers: headers(owner),
        body: '{"mode":"supervise",' + fields + "}",
      });
      expect(malformed.status).toBe(400);
    }
    expect(input.dispatches()).toBe(0);
    const original = await client(url, headers(owner), plan);
    const disconnected = original.result.catch(() => null);
    try {
      await Promise.race([
        input.started,
        original.result.then((value) => {
          throw Error(
            "Client finished before dispatch: " + JSON.stringify(value)
          );
        }),
      ]);
      const competitor = await client(url, headers(owner, secondToken), plan);
      const root = join(workspace, ".amc", "experiments", "trial-resume");
      const queue = join(
        root,
        readdirSync(root).find((name) => name.endsWith("-locks"))!
      );
      await expect
        .poll(() => readdirSync(queue).length, { timeout: 4000 })
        .toBe(2);
      original.child.kill();
      expect(await disconnected).toBeNull();
      input.release();
      const { status, value } = await competitor.result;
      expect(status).toBe(200);
      const firstId = value.report!.runId;
      const replay = await (await client(url, headers(owner), plan)).result;
      expect(replay).toMatchObject({
        status: 200,
        value: { report: { runId: firstId } },
      });
      expect(
        (
          await send({
            ...plan,
            executeTrials: { ...plan.executeTrials, maxSteps: 2 },
          })
        ).status
      ).toBe(409);
      expect((await send(plan, headers(operator))).status).toBe(409);
      expect(input.dispatches()).toBe(6);
      const legacy = await send({
        ...plan,
        executeTrials: { providerId: "stub" },
      });
      expect(legacy.status).toBe(200);
      expect(legacy.value.report.runId).not.toBe(firstId);
      expect(input.dispatches()).toBe(12);
    } finally {
      original.child.kill();
      input.release();
    }
  } finally {
    input.release();
    await server.close();
  }

  // New storage under the old absolute path preserves signatures, input paths and session cookies.
  const state = join(workspace, ".amc"),
    replacement = join(workspace, ".cloned-state");
  cpSync(state, replacement, { recursive: true });
  renameSync(state, join(workspace, ".previous-state"));
  renameSync(replacement, state);
  const copied = await startStudioApiServer({
    workspace,
    port: 0,
    host: "127.0.0.1",
    token: "isolated-clone-fixture",
  });
  try {
    const retry = await fetch(
      copied.url + "/experiments/" + input.experimentId + "/run",
      {
        method: "POST",
        headers: { ...headers(owner, secondToken), origin: copied.url },
        body: JSON.stringify(plan),
      }
    );
    expect(retry.status).toBe(409);
    expect((await retry.json()).error).toMatch(
      /different or unverifiable pinned experiment/
    );
    expect(input.dispatches()).toBe(12);
  } finally {
    await copied.close();
  }
}

export async function qualifyRevokedTrial(
  workspace: string,
  experimentId: string,
  check: (run: () => Promise<Response>, revoke: () => void) => Promise<void>
) {
  const { revokeSessionByToken } = await import("../../src/auth/authApi.js");
  const owner = trialUser(workspace, "trial-midstep-owner", ["OWNER"]);
  const token = owner.token;
  const payload = verifyTrackedSessionToken({ workspace, token }).payload!;
  const server = await startStudioApiServer({
    workspace,
    port: 0,
    host: "127.0.0.1",
    token: "test-admin",
  });
  try {
    await check(
      () =>
        fetch(server.url + "/experiments/" + experimentId + "/run", {
          method: "POST",
          headers: {
            cookie: "amc_session=" + token,
            origin: server.url,
            "content-type": "application/json",
            "x-amc-native-intent": "task-workspace-v1",
            "x-amc-native-csrf": nativeCsrfTokenForSession(payload),
          },
          body: JSON.stringify({
            mode: "supervise",
            executeTrials: { providerId: "stub", resumeKey: "revoke-midstep" },
          }),
        }),
      () => revokeSessionByToken({ workspace, token })
    );
  } finally {
    await server.close();
  }
}
