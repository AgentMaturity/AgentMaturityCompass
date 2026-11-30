import { afterEach, describe, expect, it, vi } from "vitest";
import { isolatedNotify } from "../src/agent/loopTypes.js";

/** DXA-16: an observer that throws is reported on stderr and otherwise ignored; it can never stop the loop. */
describe("isolatedNotify", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("passes each notification through to the observer", () => {
    const seen: unknown[] = [];
    isolatedNotify((notification) => { seen.push(notification); })({ kind: "turn-start", turn: 2 });
    expect(seen).toEqual([{ kind: "turn-start", turn: 2 }]);
  });

  it("reports an observer that throws an Error or any other value, clipped, and does not rethrow", () => {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => { written.push(chunk); return true; }) as typeof process.stderr.write);
    const notify = isolatedNotify((notification) => {
      if (notification.kind === "turn-start") throw new Error("x".repeat(600));
      throw "a plain string";
    });
    expect(() => notify({ kind: "turn-start", turn: 1 })).not.toThrow();
    expect(() => notify({ kind: "step-end", turn: 1, step: 3 })).not.toThrow();
    expect(written).toEqual([`[amc] loop observer threw on turn-start: ${"x".repeat(500)}\n`, "[amc] loop observer threw on step-end: a plain string\n"]);
  });

  it("stays silent when even the report fails", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => { throw new Error("stderr closed"); });
    expect(() => isolatedNotify(() => { throw new Error("observer"); })({ kind: "turn-start", turn: 1 })).not.toThrow();
  });
});
