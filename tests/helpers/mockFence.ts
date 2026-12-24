import { vi } from "vitest";

/** A fence that is there on every computer and only notes the commands. `there: false` is a computer without one, and `end` is how a command ends. */
export const fence = { there: true, commands: [] as string[], end: {} };
const backend = {
  available: () => fence.there ? { ok: true } : { ok: false, reason: "no fence", installed: false },
  run: (request: { command?: string; args?: readonly string[] }) => {
    fence.commands.push(JSON.stringify(request));
    return Promise.resolve({ confined: true, backend: "seatbelt", failure: null, exitCode: 0, timedOut: false, stdout: "it ran", stderr: "", writableRoots: [], treeExitProven: true, ...fence.end });
  }
};
vi.mock("../../src/sandbox/bwrapBackend.js", async (original) => ({ ...await original<typeof import("../../src/sandbox/bwrapBackend.js")>(), bwrapBackend: () => ({ kind: "bwrap", ...backend }) }));
vi.mock("../../src/sandbox/seatbeltNativeShell.js", async (original) => ({ ...await original<typeof import("../../src/sandbox/seatbeltNativeShell.js")>(), seatbeltNativeShell: () => ({ kind: "seatbelt", ...backend }) }));
