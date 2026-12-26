import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const backupDir = "src/ops/backup";
const gate = `${backupDir}/backupDeletion.ts`;
const engine = `${backupDir}/backupEngine.ts`;
const src = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("backup deletion inventory", () => {
  it("lists scratch removal, copy retention, secret deletion and the archive replacement gate", () => {
    const inventory = JSON.parse(src("scripts/deletion-executors.json")) as {
      sites: Array<{ path: string; line: number; source: string; status: string }>;
    };
    const entries = inventory.sites.filter(row => row.path.startsWith(`${backupDir}/`));
    const effects = readdirSync(new URL(`../${backupDir}`, import.meta.url)).filter(name => name.endsWith(".ts"))
      .flatMap(name => {
        const path = `${backupDir}/${name}`;
        return src(path).split("\n").flatMap((line, index) =>
          line.includes("deleteVaultSecret(workspace, SECRET)") ? [{ path, line: index + 1, source: line.trim(), status: "non-data-exempt" }] :
          /\b(?:rmSync|unlinkSync|rmdirSync|rm|unlink|rmdir)\s*\(/.test(line) ||
            (path === engine && line.includes("writeFileAtomic(outFile, "))
            ? [{ path, line: index + 1, source: line.trim(), status: "gated" }] : []);
      });
    // Two scratch removals, retention cleanup, the saved secret and the sync and async archive publications; the inventory lists the physical effects.
    expect(effects).toHaveLength(6);
    expect(entries).toHaveLength(effects.length);
    for (const effect of effects) expect(entries).toContainEqual(expect.objectContaining(effect));
    expect(src(engine)).toContain("function removeScratch(workspace: string, path: string, executor: string, admit = withBackupDeletion)");
    expect(src(gate)).toContain("return withBackupDeletion(sources, executor, effect);");
    // Both publications reach an existing archive only through the shared replacement gate.
    expect(src(engine).match(/\breplaceBackup\(/g)).toHaveLength(3);
    expect(src(engine)).toContain('return withBackupDeletion(source, "backup.replace", publish);');
    expect(src(gate)).toContain("return withDeletionGate({ workspace, executor, target: { kind } }, next");
  });
});
