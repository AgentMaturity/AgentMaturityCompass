/**
 * HP-22: the unmocked seam. The folder is fixed per platform, only root counts as owner, and the extra write check asks
 * the operating system (so group membership and macOS access-control entries count), not the mode bits.
 */
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MANAGED_DIR, trustedOwner, writableByThisProcess } from "../src/managed/managedPaths.js";
import { rootOwnedDirectories } from "../src/sandbox/rootOwnedPath.js";
import { layerBase } from "./helpers/managedLayer.js";

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe("the organisation folder seam", () => {
  it("names the fixed system folder for this platform and trusts only root", () => {
    const expected = process.platform === "darwin" ? "/Library/Application Support/AMC/managed" : process.platform === "linux" ? "/etc/amc/managed" : null;
    expect(MANAGED_DIR).toBe(expected);
    expect(trustedOwner(0)).toBe(true);
    expect(trustedOwner(501)).toBe(false);
  });

  it("asks the system whether this process can write a path", () => {
    if (process.getuid?.() === 0) return; // root writes everything; the check answers false for root by design
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-paths-")));
    dirs.push(dir);
    writeFileSync(join(dir, "open.json"), "{}");
    writeFileSync(join(dir, "locked.json"), "{}");
    chmodSync(join(dir, "locked.json"), 0o444);
    expect(writableByThisProcess(join(dir, "open.json"))).toBe(true);
    expect(writableByThisProcess(join(dir, "locked.json"))).toBe(false);
    expect(() => writableByThisProcess(join(dir, "missing.json"))).toThrow(/ENOENT/);
  });

  it("walks every folder up to the root for owner and write bits", () => {
    const dir = realpathSync(mkdtempSync(join(layerBase(), "amc-hp22-chain-")));
    dirs.push(dir);
    expect(rootOwnedDirectories("/usr/bin")).toBe(true);
    expect(rootOwnedDirectories(dir)).toBe(false);
    expect(rootOwnedDirectories(dir, uid => uid === 0 || uid === process.getuid!())).toBe(true);
  });
});
