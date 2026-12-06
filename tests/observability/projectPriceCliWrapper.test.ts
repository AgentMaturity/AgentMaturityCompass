/** In-process checks of the `amc observe prices` wrappers; the price book and invoice stores are replaced here. */
import { Command } from "commander";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const stores = vi.hoisted(() => ({
  reconcileProjectInvoice: vi.fn(() => ({ invoice: "matched" })),
  savePriceBook: vi.fn(() => ({ revision: "r1" })),
  reconcileProjectUsage: vi.fn(() => ({ usage: "reconciled" })),
}));
vi.mock("../../src/observability/projectInvoice.js", () => ({ reconcileProjectInvoice: stores.reconcileProjectInvoice }));
vi.mock("../../src/observability/projectPriceBook.js", () => ({
  savePriceBook: stores.savePriceBook, reconcileProjectUsage: stores.reconcileProjectUsage,
}));
import { registerProjectPriceCommands } from "../../src/observability/projectPriceCli.js";

const cwd = process.cwd();
let workspace = "";
let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-price-cli-")));
  process.chdir(workspace);
  logs = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.chdir(cwd);
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rmSync(workspace, { recursive: true, force: true });
});
const run = (...args: string[]) => {
  const root = new Command().exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerProjectPriceCommands(root.command("observe"));
  return root.parseAsync(["node", "amc", "observe", "prices", ...args]);
};

it("imports a price book, reconciles usage and an invoice in the current workspace", async () => {
  const book = join(workspace, "book.json");
  writeFileSync(book, JSON.stringify({ rates: [1] }));
  await run("import", book);
  expect(stores.savePriceBook).toHaveBeenCalledWith(workspace, { rates: [1] });
  expect(logs.mock.calls.at(-1)?.[0]).toBe('{"revision":"r1"}');
  await run("reconcile", book, "--project", "support", "--revision", "abc");
  expect(stores.reconcileProjectUsage).toHaveBeenCalledWith(workspace, "abc", "support", { rates: [1] });
  expect(JSON.parse(String(logs.mock.calls.at(-1)?.[0]))).toEqual({ usage: "reconciled" });
  await run("invoice", "statement.json", "--project", "support", "--agent", "a1", "--session-token-file", "tok", "--fx", "fx.json");
  expect(stores.reconcileProjectInvoice).toHaveBeenCalledWith(workspace, "statement.json", { project: "support", agent: "a1", sessionTokenFile: "tok", fx: "fx.json" });
  expect(JSON.parse(String(logs.mock.calls.at(-1)?.[0]))).toEqual({ invoice: "matched" });
});

it("refuses malformed JSON, a missing file and missing required options", async () => {
  const bad = join(workspace, "bad.json");
  writeFileSync(bad, "{not json");
  await expect(run("import", bad)).rejects.toThrow(SyntaxError);
  await expect(run("import", join(workspace, "missing.json"))).rejects.toThrow();
  await expect(run("reconcile", bad, "--project", "support")).rejects.toThrow(/--revision/);
  await expect(run("invoice", "s.json", "--project", "p", "--agent", "a")).rejects.toThrow(/--session-token-file/);
  expect(stores.savePriceBook).not.toHaveBeenCalled();
  expect(stores.reconcileProjectInvoice).not.toHaveBeenCalled();
});
