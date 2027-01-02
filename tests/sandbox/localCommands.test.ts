import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { fenceFields, hiddenNamesFor } from "../../src/sandbox/fenceFields.js";
import { hidesName, needsItsFolder, pathsWithNames, seatbeltHiddenNames } from "../../src/sandbox/hiddenNames.js";
import { closedHomes, homeNote, openInHome } from "../../src/sandbox/homeReading.js";
import { amcPorts, localServers, mayNotListen, portsStayClosed, runningGroups } from "../../src/sandbox/localPorts.js";
import { endLeftovers } from "../../src/sandbox/seatbeltLeftovers.js";
import { seatbeltNetworkRules, seatbeltOwnSocketRules, seatbeltSocketFileRules } from "../../src/sandbox/seatbeltRules.js";
import { at, ownHome } from "../settings/home.js";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../src/exec/runProcess.js", () => ({ runProcess: run }));
vi.mock("../../src/studio/studioState.js", () => ({ readStudioState: () => ({ apiPort: 62001 }) }));
ownHome();
function output(text: string, droppedBytes = 0) {
  return { done: Promise.resolve({ stdout: { text, droppedBytes }, exitCode: 0, terminatedBy: null }) };
}

test("a linked worktree opens only the matching Git directory and tools in the home folder", () => {
  vi.stubEnv("HOME", at.home);
  const workspace = join(at.home, "project"), git = join(at.home, "meta"), tools = join(at.home, "bin");
  for (const directory of [workspace, git, tools]) mkdirSync(directory);
  writeFileSync(join(workspace, ".git"), "gitdir: ../meta\n");
  const opened = () => openInHome({ workspace, path: tools, also: [at.home] });
  expect(opened()).not.toContain(git);
  writeFileSync(join(git, "gitdir"), join(workspace, ".git"));
  expect(opened()).toEqual(expect.arrayContaining([workspace, git, tools]));
  expect(opened()).not.toContain(at.home);
  expect(closedHomes()).toContain(at.home);
  expect(homeNote(true, "EPERM ../notes")).toContain("home folder");
  expect(homeNote(false, "EPERM ../notes")).toBe("EPERM ../notes");
});

test("hidden names apply across spellings, preserve parent protections and refuse incomplete scans", () => {
  const hiddenNames = ["**/.env", "**/café/keys/**"];
  expect(fenceFields.times.safeParse({ usual: 5, longest: 2 }).success).toBe(false);
  expect(fenceFields.hiddenNames.safeParse(["a/**/b"]).success).toBe(false);
  expect(hiddenNamesFor({ hiddenNames })).toEqual({ hiddenNames });
  expect(() => hiddenNamesFor({ hiddenNames, remote: {} })).toThrow(/did not start/);
  expect(hidesName(hiddenNames, "closed: CAFÉ/KEYS")).toBe(true);
  const blocked = join(at.project, ".ENV");
  writeFileSync(blocked, "test");
  symlinkSync(blocked, join(at.project, "link"));
  expect(pathsWithNames(at.project, hiddenNames)).toEqual([blocked]);
  expect(needsItsFolder(hiddenNames, at.project, blocked)).toBe(false);
  expect(seatbeltHiddenNames(at.project, hiddenNames).join(" ")).toContain("file-write-unlink");
  expect(() => pathsWithNames(at.project, hiddenNames, { entries: 0, files: 5, milliseconds: 5000 })).toThrow(/did not start/);
});

test("port rules separate this workspace's jobs from other listeners and exempt only the filter", async () => {
  expect(amcPorts(at.project, { AMC_GATEWAY_PORT: "62002" })).toEqual(expect.arrayContaining([62001, 62002]));
  run.mockReturnValueOnce(output(",state,\njob.10,,\ntcp4 127.0.0.1:61001<->*:*,Listen,\nother.11,,\ntcp6 ::1.61002<->*:*,Listen,\ntcp4 *:61003<->*:*,Listen,"))
    .mockReturnValueOnce(output("10 44\n11 99"));
  runningGroups.set(44, at.project);
  try {
    const { closed } = await localServers(at.project, { reach: [61003, 62001] });
    expect(closed).toEqual(expect.arrayContaining([62001, 61002]));
    expect(closed).not.toContain(61001);
    expect(closed).not.toContain(61003);
  } finally { runningGroups.delete(44); }
  run.mockReturnValueOnce(output("closed"));
  expect(await portsStayClosed("profile", [61001, 61002], 61001)).toBe(true);
  expect(run.mock.lastCall?.[0].argv.slice(-1)).toEqual(["61002"]);
  expect(seatbeltNetworkRules(null)).toEqual(["(deny network*)"]);
  expect(seatbeltNetworkRules(null, [])).toContainEqual(expect.stringContaining("allow network-bind"));
  const rules = seatbeltNetworkRules(61001, [61002]);
  expect(rules.join(" ")).toContain('deny network-outbound (remote ip "*:61002")');
  expect(rules.at(-1)).toContain("localhost:61001");
  expect(seatbeltOwnSocketRules(at.home).every(rule => rule.includes(at.home))).toBe(true);
  expect(seatbeltSocketFileRules([at.home]).join(" ")).toContain("FIFO");
});

test("unreadable listeners and incomplete checks never open a port", async () => {
  run.mockReturnValueOnce(output("unrecognized")).mockReturnValueOnce(output("closed", 1));
  expect(await localServers(at.project, { reach: [] })).toMatchObject({ closed: null, note: expect.stringContaining("no servers") });
  expect(await portsStayClosed("profile", [62001], null)).toBe(false);
  expect(mayNotListen("listen EPERM")).toMatch(/start no servers/);
  expect(mayNotListen("ok")).toBe("");
});

test("cleanup signals only the command's own family and reports an uncertain survivor", async () => {
  const uid = process.getuid?.(), time = "Mon Jan 1 00:00:00 2024";
  const me = process.pid + " 10 " + uid + " " + time;
  const list = (pid: number, parent: number) => [pid, parent, uid, time].join(" ");
  const markers = { startedAt: 1, privateTmp: "/tmp/private-call", folders: ["/work"] };
  const kill = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (signal === 0 && pid !== 70003) throw new Error("ended");
    return true;
  });
  let round = 0;
  run.mockImplementation(({ argv }: { argv: string[] }) => {
    if (argv[0] === "/usr/sbin/lsof") return output("p70001\nftxt\nn/bin/one\np70003\nfcwd\nn/work\nftxt\nn/bin/unknown");
    if (argv[0] === "/usr/bin/osascript") return output("");
    if (argv[1] === "-axo") {
      round++;
      return output([me, list(70003, 1), ...(round === 1 ? [list(70001, 1), list(70002, 70001)] : [])].join("\n"));
    }
    return output(["70001 one" + (argv[1] === "-Eww" ? " TMPDIR=/tmp/private-call/" : ""), "70002 child", "70003 unknown"].join("\n"));
  });
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now += 1000);
  const result = await endLeftovers(markers);
  expect(kill.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([[70001, "SIGTERM"], [70002, "SIGTERM"]]);
  expect(result).toMatchObject({ looked: true, clear: false });
  expect(result.notes.join(" ")).toMatch(/ended 2 programs.*unknown \(number 70003\)/);
  run.mockReturnValueOnce(output("unavailable"));
  expect((await endLeftovers(markers)).looked).toBe(false);
});
