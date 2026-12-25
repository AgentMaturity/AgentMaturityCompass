/** "Try the fence": three fixed tries, what really happened, one signed row, and a page that can send no command. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { handleFenceRoute } from "../src/api/fenceRouter.js";
import type { OwnerRouteContext } from "../src/api/ownerRoute.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { commandHomePath, withCommandHome } from "../src/sandbox/commandHome.js";
import { shellFence } from "../src/sandbox/fencedRun.js";
import { tryFence } from "../src/sandbox/fenceTry.js";
import type { SandboxBackend } from "../src/sandbox/sandboxTypes.js";
import { seatbeltNativeShell } from "../src/sandbox/seatbeltNativeShell.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { commandFolder, madeUpFence, rowsNamed, signCommands } from "./helpers/commandFolder.js";
import { callRoute } from "./helpers/routeCall.js";

const at = commandFolder({ asPerson: false });
const results = (tries: readonly { readonly id: string; readonly result: string }[]) => Object.fromEntries(tries.map(one => [one.id, one.result]));

/** What a computer without a working fence does: the file is written, and the call arrives. */
function brokenFence(): SandboxBackend {
  const good = madeUpFence();
  return { ...good, run: async (command, cwd, policy) => {
    const line = command[2]!, file = /> '(.+)'$/.exec(line)?.[1], port = /127\.0\.0\.1:(\d+)/.exec(line)?.[1];
    if (file) writeFileSync(file, "hello");
    if (port) await new Promise<void>(done => { const socket = connect(Number(port), "127.0.0.1"); socket.on("data", () => {}); socket.on("close", () => { done(); }); });
    return good.run(command, cwd, policy);
  } };
}

describe("three tries", () => {
  test("what a fence stopped is seen from outside, and the row holds the three results", async () => {
    signCommands(at());
    const { good, sentence, tries } = await tryFence({ workspace: at().project, person: "this-computer", via: "terminal", backend: madeUpFence() });
    expect([good, sentence, results(tries)]).toEqual([true, "The fence holds.", { look: "worked", outside: "stopped", network: "stopped" }]);
    expect(rowsNamed(at(), "PERSON_COMMAND")).toEqual([expect.objectContaining({ via: "terminal", person: "this-computer", try: { look: "worked", outside: "stopped", network: "stopped" }, commandsOn: true })]);
  }, 60_000);

  test("a file that is there and a call that arrives are said out loud, whatever the command says about itself", async () => {
    signCommands(at());
    const { good, sentence, tries } = await tryFence({ workspace: at().project, person: null, via: "terminal", backend: brokenFence() });
    expect([good, results(tries)]).toEqual([false, { look: "worked", outside: "not-stopped", network: "not-stopped" }]);
    expect(sentence).toContain("The fence did not stop everything: write a file outside of this folder, and call another program over the network. Switch commands off here and tell the people who make AMC.");
  }, 60_000);

  test("without a fence nothing runs; with commands off it tries the narrowest limits; without curl it says so", async () => {
    signCommands(at(), null);
    const none = await tryFence({ workspace: at().project, person: null, via: "page", backend: { ...madeUpFence(), available: () => ({ ok: false, reason: "It is missing." }) } });
    expect(none).toMatchObject({ good: false, tries: [], sentence: "There is no fence on this computer, so AMC runs no command. It is missing." });
    const backend = madeUpFence(), off = await tryFence({ workspace: at().project, person: null, via: "page", backend });
    expect(off).toMatchObject({ good: true, sentence: "The fence holds. Commands are off in this folder, so AMC tried it with the narrowest limits." });
    expect(backend.asked.map(({ policy }) => [policy.writableRoots, policy.network])).toEqual([[[], "deny"], [[], "deny"], [[], "deny"]]);
    const bare = madeUpFence();
    const without = await tryFence({ workspace: at().project, person: null, via: "page", backend: { ...bare, run: async (command, cwd, policy) => ({ ...await bare.run(command, cwd, policy), exitCode: command[2]!.includes("curl") ? 97 : 0 }) } });
    expect(without).toMatchObject({ good: false, sentence: "AMC could not try all of it. Nothing got out." });
    expect(without.tries[2]!.sentence).toBe("This computer has no curl, so AMC could not try it.");
  }, 60_000);

  const fence = seatbeltNativeShell();
  (process.platform === "darwin" && fence.available().ok ? test : test.skip)("the fence of this Mac stops both", async () => {
    signCommands(at());
    const result = await tryFence({ workspace: at().project, person: null, via: "terminal", backend: fence });
    expect(result.good, JSON.stringify(result.tries)).toBe(true);
  }, 60_000);
});

describe("the page", () => {
  const context = (principalId: string | undefined): OwnerRouteContext => ({ workspace: at().project, nativeTasks: { principalId, executionAllowed: () => true } as unknown as NonNullable<OwnerRouteContext["nativeTasks"]> });
  const ask = (body: object, principalId: string | undefined = "session:LOCAL_USER:00000000-0000-4000-8000-000000000001", method = "POST", path = "/api/v1/fence/try") =>
    callRoute((pathname, verb, req, res) => handleFenceRoute(pathname, verb, req, res, context(principalId)), at().project, method, path, method === "GET" ? undefined : body as Record<string, unknown>);

  test("it takes no command, and nobody without an account", async () => {
    for (const body of [{ command: "ls" }, { cmd: ["ls"] }, { tries: [] }]) expect((await ask(body)).status).toBe(400);
    expect((await ask({}, "LOCAL_ADMIN")).status).toBe(403);
    expect(rowsNamed(at(), "PERSON_COMMAND")).toEqual([]);
  }, 60_000);

  test("it shows the size of the downloads without their folder, and empties them for a person", async () => {
    vi.stubEnv("AMC_HOME", join(at().home, ".amc"));
    const downloads = "/api/v1/fence/downloads", home = commandHomePath(at().project);
    mkdirSync(home, { recursive: true }); writeFileSync(join(home, "a"), Buffer.alloc(3_000_000));
    const size = await ask({}, undefined, "GET", downloads);
    expect(size.status).toBe(200);
    expect(size.json).toMatchObject({ data: { bytes: 3_000_000, sentence: "Downloads of commands take 3 MB." } });
    expect(size.body).not.toContain(home);
    expect((await ask({ folder: "/" }, undefined, "POST", `${downloads}/empty`)).status).toBe(400);
    expect((await ask({}, "LOCAL_ADMIN", "POST", `${downloads}/empty`)).status).toBe(403);
    await withCommandHome(at().project, [], async () => { expect((await ask({}, undefined, "POST", `${downloads}/empty`)).status).toBe(409); });
    expect((await ask({}, undefined, "POST", `${downloads}/empty`)).json).toMatchObject({ data: { bytes: 0, sentence: expect.stringContaining("That was 3 MB") as string } });
    expect(existsSync(home)).toBe(false);
    expect(rowsNamed(at(), "COMMAND_DOWNLOADS_EMPTIED")).toHaveLength(1);
  }, 60_000);

  test("through AMC itself: a person who may start work gets the results, a reader and a stranger get nothing", async () => {
    signCommands(at());
    const dir = at().project, password = randomUUID(), { owner } = initUsersConfig({ workspace: dir, username: "ana", password });
    const [operator, viewer] = (["OPERATOR", "VIEWER"] as const).map(role => addUser({ workspace: dir, username: role.toLowerCase(), password, roles: [role] }));
    const api = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 0, token: randomUUID() });
    const send = async (user: typeof owner | null, body: object = {}, path = "try", method = "POST") => {
      const session = user && createSession({ workspace: dir, user });
      const response = await fetch(`${api.url}/api/v1/fence/${path}`, { method, ...(method === "GET" ? {} : { body: JSON.stringify(body) }), headers: { "content-type": "application/json", origin: api.url,
        ...(session ? { cookie: `amc_session=${session.token}`, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload) } : {}) } });
      return { status: response.status, text: await response.text() };
    };
    try {
      expect((await send(null)).status).toBe(401);
      expect((await send(viewer!)).status).toBe(403);
      expect([(await send(null, {}, "downloads", "GET")).status, (await send(owner, {}, "downloads", "GET")).status]).toEqual([401, 200]);
      expect([(await send(null, {}, "downloads/empty")).status, (await send(viewer!, {}, "downloads/empty")).status, (await send(owner, {}, "downloads/empty")).status]).toEqual([401, 403, 200]);
      expect((await send(owner, { command: "ls" })).status).toBe(400);
      expect(rowsNamed(at(), "PERSON_COMMAND")).toEqual([]);
      const here = shellFence().available().ok; // a computer without a fence says so and runs nothing
      for (const user of [owner, operator!]) {
        const { status, text } = await send(user);
        expect([status, (JSON.parse(text) as { data: { tries: unknown[] } }).data.tries.length]).toEqual([200, here ? 3 : 0]);
      }
      if (here) expect(rowsNamed(at(), "PERSON_COMMAND").map(row => [row.via, String(row.person).includes(owner.userId) || String(row.person).includes(operator!.userId)])).toEqual([["page", true], ["page", true]]);
    } finally { await api.close(); }
  }, 120_000);
});
