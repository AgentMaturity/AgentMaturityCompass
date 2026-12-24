/** After Ctrl+C the program that works says so in the middle of the live text, where a colour would be read as letters. */
import chalk from "chalk";
import { afterEach, expect, test, vi } from "vitest";
import { armTurnSignals } from "../src/cli-agent-options.js";
import { LIVE_FRAME_ENV } from "../src/llm/adapter/liveTextPreview.js";

const level = chalk.level;
afterEach(() => { chalk.level = level; vi.unstubAllEnvs(); });

test.each([["1", false], [undefined, true]])("the sentence of a stop has no colour inside the chat (%s)", (live, coloured) => {
  chalk.level = 1;
  vi.stubEnv(LIVE_FRAME_ENV, live);
  const said: string[] = [], cancel = vi.fn();
  const before = process.listeners("SIGINT");
  const disarm = armTurnSignals({ cancel, shutdown: async () => {} } as never, { log: () => {}, error: line => { said.push(line); }, fail: () => {} });
  try { (process.listeners("SIGINT").find(one => !before.includes(one)) as () => void)(); } finally { disarm(); }
  expect(cancel).toHaveBeenCalledWith({ kind: "user" });
  expect(said[0]!.includes("\u001b[")).toBe(coloured);
  expect(said[0]).toContain("cancelling the turn (cause: user)");
});
