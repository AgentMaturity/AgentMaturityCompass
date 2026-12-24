/** After a stop the chat speaks itself. A sentence of the program that works would stand in the middle of the answer. */
import chalk from "chalk";
import { afterEach, expect, test, vi } from "vitest";
import { armTurnSignals } from "../src/cli-agent-options.js";
import { LIVE_FRAME_ENV } from "../src/llm/adapter/liveTextPreview.js";

const level = chalk.level;
afterEach(() => { chalk.level = level; vi.unstubAllEnvs(); });

test.each([["1", 0], [undefined, 1]])("a stop is said by the program only outside the chat (%s)", (live, times) => {
  chalk.level = 1;
  vi.stubEnv(LIVE_FRAME_ENV, live);
  const said: string[] = [], cancel = vi.fn();
  const before = process.listeners("SIGINT");
  const disarm = armTurnSignals({ cancel, shutdown: async () => {} } as never, { log: () => {}, error: line => { said.push(line); }, fail: () => {} });
  try { (process.listeners("SIGINT").find(one => !before.includes(one)) as () => void)(); } finally { disarm(); }
  expect(cancel).toHaveBeenCalledWith({ kind: "user" });
  expect(said).toHaveLength(times);
  expect(said.join("")).toBe(times === 0 ? "" : "\u001b[33m\ncancelling the turn (cause: user)…\u001b[39m".replace("\n", "\u001b[39m\n\u001b[33m"));
});
