import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { leaving, inMegabytes } from "../src/computer/leaving.js";
import { cameFrom, newerVersion, versionNote, weeklyNewer } from "../src/computer/newerVersion.js";
import { setMode } from "../src/mode/mode.js";
import { openExternalUrl } from "../src/utils/openExternalUrl.js";
import { ownHome, at, leave, PERSON } from "./settings/home.js";

const fake = vi.hoisted(() => ({ ask: vi.fn(), spawn: vi.fn() }));
vi.mock("../src/residency/checkEgress.js", () => ({ residencyFetch: fake.ask, isEgressRefusal: () => false }));
vi.mock("node:child_process", async importOriginal => ({ ...await importOriginal<typeof import("node:child_process")>(), spawn: fake.spawn }));
ownHome();

test("uninstall instructions measure nested records and leave the contents alone", () => {
  const folder = join(at.project, "AMC.app");
  expect(cameFrom(folder)).toBe("app");
  expect(leaving(at.project, folder).folders.some(item => item.path === join(at.project, ".amc"))).toBe(false);
  const records = join(at.project, ".amc", "records");
  mkdirSync(records, { recursive: true });
  writeFileSync(join(records, "entry"), "abc");
  const result = leaving(at.project, folder);
  expect(result.steps.map(step => step.run)).toEqual(["amc backup create --help", "amc connect hooks remove --help", "amc vault forget", "amc down", null, null]);
  expect(result.folders[0]).toMatchObject({ bytes: 3, atLeast: false });
  expect(inMegabytes(result.folders[0]!)).toBe("less than 1 MB");
  expect(inMegabytes({ bytes: 2097152, atLeast: true })).toBe("more than 2 MB");
  expect(readFileSync(join(records, "entry"), "utf8")).toBe("abc");
});

test("only a person checks the release redirect, with no credentials or download", async () => {
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    vi.stubEnv(key, undefined);
    vi.stubEnv(key.toLowerCase(), undefined);
  }
  const release = "https://github.com/AgentMaturity/AgentMaturityCompass/releases/tag/v2.10.0";
  fake.ask.mockResolvedValueOnce(Response.redirect(release));
  expect(await newerVersion(at.project, undefined, "2.9.9")).toMatchObject({ newer: true, newest: "2.10.0" });
  expect(fake.ask).toHaveBeenCalledWith(at.project, "network-tool", expect.stringContaining("/releases/latest"), expect.objectContaining({ method: "HEAD", credentials: "omit" }));
  fake.ask.mockResolvedValueOnce(Response.redirect("https://example.org/v9.0.0"));
  await expect(newerVersion(at.project)).rejects.toThrow(/read the number/);
  fake.ask.mockRejectedValueOnce(new Error("offline"));
  await expect(newerVersion(at.project)).rejects.toThrow(/no answer/);
  const ask = vi.fn(async () => "2.0.0");
  for (const [here, newer] of [["2.0.0-beta.1", true], ["2.0.0", false], ["3.0.0", false], ["dev", false]] as const) {
    expect((await newerVersion(at.project, ask, here)).newer).toBe(newer);
  }
  setMode(at.project, "agent");
  await expect(newerVersion(at.project, ask)).rejects.toThrow(/Only a person/);
  expect(ask).toHaveBeenCalledTimes(4);
});

test("opening a link detaches the child and handles an unavailable launcher", () => {
  const child = { on: vi.fn(), unref: vi.fn() };
  fake.spawn.mockReturnValueOnce(child).mockImplementationOnce(() => { throw new Error("no launcher"); });
  const url = "https://example.org/?page=1&size=2";
  expect(openExternalUrl(url)).toBe(true);
  expect(fake.spawn.mock.calls[0]?.[1]).toContain(process.platform === "win32" ? url.replace("&", "^&") : url);
  expect(child.unref).toHaveBeenCalledOnce();
  expect(child.on).toHaveBeenCalledWith("error", expect.any(Function));
  child.on.mock.calls[0]![1](new Error("missing"));
  expect(openExternalUrl(url)).toBe(false);
});

test.each([["win32", "cmd"], ["linux", "xdg-open"], ["darwin", "open"]])("selects the %s link launcher", (platform, command) => {
  const original = process.platform;
  fake.spawn.mockReturnValueOnce({ on: vi.fn(), unref: vi.fn() });
  try {
    Object.defineProperty(process, "platform", { value: platform });
    expect(openExternalUrl("https://example.org/?a&b")).toBe(true);
    expect(fake.spawn).toHaveBeenLastCalledWith(command, platform === "win32" ? ["/c", "start", "", "https://example.org/?a^&b"] : ["https://example.org/?a&b"],
      { detached: true, stdio: "ignore" });
  } finally { Object.defineProperty(process, "platform", { value: original }); }
});

const day = 86_400_000;
test("the terminal mentions weekly checks once after the first day", () => {
  const start = Date.now();
  expect(versionNote(at.project, start)).toEqual([]);
  expect(versionNote(at.project, start + day - 1)).toEqual([]);
  expect(versionNote(at.project, start + day + 1)).toEqual([expect.stringContaining("amc settings set news.version weekly")]);
  expect(versionNote(at.project, start + 9 * day)).toEqual([]);
});

test("two windows share one weekly check and keep its number through an offline week", async () => {
  const ask = vi.fn(async () => "999.1.2"), now = Date.now();
  const look = (days: number) => weeklyNewer(at.project, PERSON, ask, now + days * day);
  expect(await look(0)).toBeNull();
  expect(ask).not.toHaveBeenCalled();
  leave({ "news.version": "weekly" });
  await Promise.all([look(0), look(0)]);
  expect(await look(6)).toMatchObject({ newest: "999.1.2", newer: true });
  expect(ask).toHaveBeenCalledOnce();
  ask.mockRejectedValueOnce(new Error("offline"));
  expect(await look(7)).toMatchObject({ newest: "999.1.2" });
  await look(13);
  expect(ask).toHaveBeenCalledTimes(2);
  await look(14);
  expect(ask).toHaveBeenCalledTimes(3);
});

test("a damaged version file starts one fresh week for the person who opted in", async () => {
  const ask = vi.fn(async () => "999.0.1");
  leave({ "news.version": "weekly" });
  mkdirSync(join(at.home, "state", "newer-version"), { recursive: true });
  writeFileSync(join(at.home, "state", "newer-version", "this-computer.json"), "{");
  for (let i = 0; i < 2; i++) expect(await weeklyNewer(at.project, PERSON, ask)).toMatchObject({ newest: "999.0.1" });
  expect(ask).toHaveBeenCalledOnce();
  leave({ "news.version": "never" });
  expect(await weeklyNewer(at.project, PERSON, ask)).toBeNull();
});

test("amc update exits when the local proxy accepts the request and stays silent", async () => {
  const { execFile } = await import("node:child_process");
  const { createServer } = await import("node:net");
  const sockets = new Set<import("node:net").Socket>();
  let request = "";
  const proxy = createServer(socket => {
    sockets.add(socket);
    socket.on("data", bytes => { request += String(bytes); });
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => proxy.once("error", reject).listen(0, "127.0.0.1", resolve));
  try {
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("The proxy needs a port");
    const url = "http://127.0.0.1:" + address.port;
    const env = { HOME: at.home, AMC_HOME: at.home, AMC_WORKSPACE: at.project, PATH: process.env.PATH,
      NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: url, HTTP_PROXY: url, NO_PROXY: "localhost,127.0.0.1", AMC_NO_AUTO_REBUILD: "1" };
    const result = await new Promise<{ code: unknown; stderr: string }>(done => {
      execFile(process.execPath, [join(process.cwd(), "dist/amc.js"), "update"], { cwd: at.project, env, timeout: 30_000 },
        (error, _out, stderr) => done({ code: error?.code, stderr }));
    });
    expect(request).toMatch(/^CONNECT github\.com:443 /);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/no answer|timed out|did not answer/i);
  } finally {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  }
}, 35_000);
