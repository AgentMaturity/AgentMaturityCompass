import { expect, test, vi } from "vitest";
import { namesForNewChat } from "../../src/studio/chatToolNames.js";
import type { Entry } from "../../src/studio/nativeTaskEntry.js";
import { nativeTaskRest } from "../../src/studio/nativeTaskRest.js";

const background = vi.hoisted(() => vi.fn());
vi.mock("../../src/sdk/nativeSdkLaunch.js", () => ({ chatBackground: background }));

test("a scheduled chat gets only the file readers on its list and asks no questions", () => {
  const actor = { agentId: "default", principalId: "session:LOCAL_USER:owner", demo: false, pageChat: true } as const;
  const all = ["fs.read", "bash", "ask_user", "plan_exit", "fs.write", "web_search", "grep", "ls", "glob", "job_start"];
  const planned = (names: string[]) => namesForNewChat("project", actor, names, all.map(name => ({ name })), true, true);
  expect(planned(all)).toEqual(["fs.read", "glob", "grep", "ls"]);
  expect(planned(["fs.read", "fs.read", "bash"])).toEqual(["fs.read"]);
  expect(planned([])).toEqual([]);
});

const idle = (): Entry => ({ client: {}, session: { sessionId: "chat" }, descriptor: {}, state: "idle",
  runtimeStartedAt: 10, touchedAt: 15 } as Entry);

test("a running command refreshes the idle time and keeps the original start time", async () => {
  const entry = idle(), stop = vi.fn(async () => {}), rest = nativeTaskRest(stop);
  background.mockResolvedValueOnce({ commands: [{ state: "runs" }] });
  await rest(entry);
  expect(stop).not.toHaveBeenCalled();
  expect(entry.touchedAt).toBeGreaterThan(15);
  expect(entry.runtimeStartedAt).toBe(10);
  background.mockResolvedValueOnce({ commands: [{ state: "ended" }] });
  await rest(entry);
  expect(stop).toHaveBeenCalledWith(entry);
});

test("a late background answer leaves a new turn or a replacement program alone", async () => {
  const stop = vi.fn(async () => {}), rest = nativeTaskRest(stop);
  for (const change of ["turn", "program"]) {
    const entry = idle();
    background.mockResolvedValueOnce({ commands: [] });
    const pending = rest(entry);
    if (change === "turn") entry.state = "running";
    else entry.client = idle().client;
    await pending;
    expect(entry.touchedAt).toBe(15);
    expect(stop).not.toHaveBeenCalled();
  }
  background.mockRejectedValueOnce(new Error("No answer"));
  const entry = idle();
  await rest(entry);
  expect(stop).toHaveBeenCalledWith(entry);
});
