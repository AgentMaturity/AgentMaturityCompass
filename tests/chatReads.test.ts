import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { handleNativeTasksRoute, type NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { folderFiles } from "../src/studio/chatReads.js";
import { scanGlob, type SearchResult, type SearchWorkerInput } from "../src/tools/builtin/grepWorker.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";

/** The names of the files behind an @. The real thread runs only from the build, so its search runs here directly. */
const answer = vi.hoisted(() => ({ now: undefined as SearchResult | undefined, asked: 0 }));
const search = (input: SearchWorkerInput): SearchResult => { answer.asked += 1; return answer.now ?? scanGlob(input as Parameters<typeof scanGlob>[0]); };
vi.mock("../src/tools/builtin/searchTools.js", () => ({ searchInWorker: (input: SearchWorkerInput) => search(input) }));

/** The signed list of the folder. Its signature has tests of its own. */
const rules = vi.hoisted(() => ({ now: {} as object, read: { name: "fs.read", allow: { paths: ["./**"] }, deny: { paths: ["closed/**"] } } }));
vi.mock("../src/toolhub/toolhubValidators.js", async original => ({ ...await original<object>(), loadVerifiedToolsConfigSnapshot: () => rules.now }));
const signed = (...allowedTools: object[]) => ({ signatureValid: true, config: { tools: { allowedTools } } });

let folder = "";
const put = (path: string, text = "words"): string => {
  const full = join(folder, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
};
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "amc-chat-reads-"));
  answer.now = undefined;
  answer.asked = 0;
  rules.now = signed(rules.read);
  for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, "");
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });

test("lists the files that a person can name, the newest first, and none that hold keys", async () => {
  put(".gitignore", "private.txt\nbuilt/\n");
  put("src/app.ts");
  utimesSync(put("my notes.md"), 1, 1);
  truncateSync(put("scan.pdf"), 20 * 1024 * 1024);
  for (const path of ["private.txt", "built/x.js", ".env", "deep/.env.local", ".ssh/id_rsa", ".aws/credentials", ".amc/vault.json", ".git/config", "node_modules/a/index.js", "dist/a.js"]) put(path);
  symlinkSync(join(folder, ".env"), join(folder, "harmless.txt"));
  const found = await folderFiles(folder, search);
  expect([...found!.files].sort()).toEqual(["my notes.md", "scan.pdf", "src/app.ts"]); // the pattern ./** does not take in .gitignore
  expect(found!.files.at(-1)).toBe("my notes.md");
  expect(found!.more).toBe(false);
});

test("offers only what the signed rules let the AI read", async () => {
  put("workspace/a.md");
  put("closed/b.md");
  put("c.md");
  expect([...(await folderFiles(folder, search))!.files].sort()).toEqual(["c.md", "workspace/a.md"]);
  rules.now = signed({ ...rules.read, allow: { paths: ["./workspace/**"] } });
  expect((await folderFiles(folder, search))!.files).toEqual(["workspace/a.md"]);
  rules.now = signed({ name: "glob" });
  expect((await folderFiles(folder, search))!.files).toEqual([]);
  rules.now = { signatureValid: false, config: null };
  expect(await folderFiles(folder, search)).toBeNull();
});

test("says that there is more, and takes no remark of the search for a name", async () => {
  put("a.md");
  answer.now = { ok: true, output: "a.md\ngone.md\n[amc: 12 more matches not shown; narrow the pattern]" };
  expect(await folderFiles(folder, search)).toEqual({ files: ["a.md"], more: true });
  answer.now = { ok: true, output: "[amc: no files match **]" };
  expect(await folderFiles(folder, search)).toEqual({ files: [], more: false });
  answer.now = { ok: false, output: "[amc: search failed: something private; results incomplete]" };
  expect(await folderFiles(folder, search)).toBeNull();
});

test("more than five thousand files: the first five thousand, and the word that there is more", async () => {
  for (let at = 0; at < 5_003; at += 1) writeFileSync(join(folder, `f${at}.txt`), "");
  const found = await folderFiles(folder, search);
  expect(found!.files).toHaveLength(5_000);
  expect(found!.more).toBe(true);
});

/** The address over real HTTP, for a person at this computer unless `more` says otherwise. */
interface Visit { init?: RequestInit; roles?: string[]; native?: object; signedOut?: boolean }
async function ask(path: string, more: Visit = {}) {
  const auth = { userId: "u1", nativeCsrfToken: "n".repeat(43), agentId: null, isAdmin: false, sessionAuthSource: "LOCAL_USER", roles: more.roles ?? ["OPERATOR"] };
  const server = createServer((req, res) => {
    void handleNativeTasksRoute(new URL(req.url!, "http://fixture.invalid").pathname, req.method!, req, res, { workspace: folder,
      nativeTasks: { service: {}, principalId: "session:LOCAL_USER:u1", demo: false, currentAuth: () => auth, ...more.native } as unknown as NativeTaskApiContext,
      revalidateAuthority: () => { if (more.signedOut) { res.statusCode = 401; res.end("{}"); } return !more.signedOut; } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/native-tasks/files${path}`, more.init);
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test("a person at this computer gets the names and nothing of what the files say", async () => {
  put("report.md", "a private sentence");
  const got = await ask("?agentId=default");
  expect(got).toEqual({ status: 200, body: { ok: true, data: { files: ["report.md"], more: false } } });
});

test("nobody else gets a name, and the folder is not searched for them", async () => {
  put("report.md");
  const others: Visit[] = [{ native: { currentAuth: () => null } }, { roles: ["VIEWER"] }, { native: { demo: true } }, { native: { principalId: "session:LOCAL_USER:u2" } },
    { init: { headers: { "x-forwarded-for": "10.0.0.1" } } }, { init: { headers: { origin: "http://elsewhere.example" } } }];
  for (const more of others) {
    expect(await ask("?agentId=default", more), JSON.stringify(more)).toMatchObject({ status: 403, body: { code: "CHAT_PRIVATE" } });
  }
  expect((await ask("?agentId=default", { signedOut: true })).status).toBe(401);
  vi.stubEnv(AGENT_ENV_MARKERS[0]!, "1");
  expect((await ask("?agentId=default")).status).toBe(403);
  expect(answer.asked).toBe(0);
  expect(resolveApiRolePolicy("/api/v1/native-tasks/files", "GET")).toEqual({ access: "operate", roles: ["OPERATOR", "OWNER"] });
  expect(resolveApiRolePolicy("/api/v1/native-tasks/options", "GET").roles).toContain("VIEWER");
});

test("refuses another method and an agent that is named twice, and does not pass on why a search failed", async () => {
  expect((await ask("?agentId=default", { init: { method: "POST", body: "{}" } })).status).toBe(404);
  expect((await ask("?agentId=default&agentId=other")).status).toBe(400);
  expect((await ask("?agentId=default&path=..")).status).toBe(400);
  answer.now = { ok: false, output: "[amc: search failed: something private; results incomplete]" };
  const failed = await ask("?agentId=default");
  expect(failed).toMatchObject({ status: 503, body: { code: "FILES_UNREADABLE" } });
  expect(JSON.stringify(failed.body)).not.toContain("something private");
});

test("the file picker reads only permitted files in the named copy", async () => {
  put("outside.md");
  for (const path of [".git", "visible.md", "closed/private.md", ".env", "src/index.ts"]) put(".agents/copies/garden/" + path);
  const list = () => ask("?agentId=default&copy=garden");
  expect(await list()).toMatchObject({ status: 200, body: { data: { files: expect.arrayContaining(["visible.md", "src/index.ts"]) } } });
  rules.now = signed({ ...rules.read, allow: { paths: ["./src/**"] } });
  expect(await list()).toMatchObject({ status: 200, body: { data: { files: ["src/index.ts"] } } });
  rules.now = { signatureValid: false, config: null };
  expect((await list()).status).toBe(503);
});

test.each(["../outside", "garden"])("the file picker refuses a missing or invalid copy %s before reading", async copy => {
  put("project.md");
  expect(await ask("?agentId=default&copy=" + encodeURIComponent(copy))).toMatchObject({ status: 409, body: { code: "COPY_GONE" } });
  expect(answer.asked).toBe(0);
});
