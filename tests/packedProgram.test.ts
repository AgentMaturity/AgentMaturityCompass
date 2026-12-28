import { expect, test, vi } from "vitest";
import { packedProgram } from "../src/packedProgram.js";

const disk = vi.hoisted(() => ({ exists: vi.fn(), read: vi.fn(), stat: vi.fn(), resolve: vi.fn(), load: vi.fn() }));
vi.mock("node:fs", () => ({ existsSync: disk.exists, readdirSync: disk.read, statSync: disk.stat }));
vi.mock("node:module", () => ({ enableCompileCache: vi.fn(), registerHooks: vi.fn(), createRequire: () => disk.load }));

test("the CLI loads a current pack and defers to newer compiled modules", () => {
  disk.exists.mockReturnValueOnce(false).mockReturnValue(true);
  expect(packedProgram()).toBeNull();
  disk.stat.mockImplementation((path: string) => ({ mtimeMs: path.endsWith("changed.json") ? 20 : 10 }));
  const entry = (name: string, dir = false) => ({ name, isDirectory: () => dir });
  disk.read.mockReturnValueOnce([entry("console", true), entry("sub", true)]).mockReturnValueOnce([entry("changed.json")]);
  expect(packedProgram()).toBeNull();
  expect(disk.read).toHaveBeenCalledTimes(2);
  expect(disk.load).not.toHaveBeenCalled();
  disk.read.mockReturnValue([entry("cli.js"), entry("notes.txt")]);
  const program = { resolveWith: disk.resolve };
  disk.load.mockReturnValue(program);
  expect(packedProgram()).toBe(program);
  expect(disk.resolve).toHaveBeenCalledWith(expect.any(Function));
});
