import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { leaving, inMegabytes } from "../src/computer/leaving.js";
import { cameFrom, newerVersion, weeklyNewer } from "../src/computer/newerVersion.js";
import { setMode } from "../src/mode/mode.js";
import { openExternalUrl } from "../src/utils/openExternalUrl.js";
import { ownHome, at, PERSON, leave } from "./settings/home.js";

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

test("weekly release news needs a choice and two windows share one check", async () => {
  const ask = vi.fn(async () => "99.1.0"), now = Date.now(), week = 7 * 86_400_000;
  const look = (atTime: number) => weeklyNewer(at.project, PERSON, ask, atTime);
  expect(await look(now)).toBeNull();
  expect(ask).not.toHaveBeenCalled();
  leave({ "news.version": "weekly" });
  await Promise.all([look(now), look(now)]);
  expect(await look(now + week - 1)).toMatchObject({ newest: "99.1.0" });
  expect(ask).toHaveBeenCalledTimes(1);
  await look(now + week);
  expect(ask).toHaveBeenCalledTimes(2);
  leave({ "news.version": "never" });
  expect(await look(now + 2 * week)).toBeNull();
  expect(ask).toHaveBeenCalledTimes(2);
});
