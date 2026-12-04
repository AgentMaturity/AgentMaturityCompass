import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { runHarnessComparison } from "../src/benchmarks/harnessComparison.js";
import { verifiedHarnessTable } from "../src/benchmarks/verifiedHarnessTable.js";
import { sha256Hex } from "../src/utils/hash.js";

test("recomputes the same table from a pinned failed fixture and rejects a changed report or trial receipt", async () => {
  const dir = mkdtempSync(join(tmpdir(),"amc-harness-table-"));
  try {
    const manifestPath = join(dir,"manifest.json"), outputDir = join(dir,"out");
    execFileSync(process.execPath,[resolve("examples/harness-comparison/support-trace/materialize.mjs"),manifestPath]);
    await runHarnessComparison({manifestPath,outputDir,allowAdapterExecution:true});
    const hash = sha256Hex(readFileSync(join(outputDir,"report.json")));
    const result = verifiedHarnessTable(outputDir,hash);
    expect(result.table).toHaveLength(1);
    expect(result.table[0]).toMatchObject({trials:1,fail:1,pass:0,unavailable:0,modelCalled:0});
    expect(verifiedHarnessTable(outputDir,hash)).toEqual(result);
    expect(() => verifiedHarnessTable(outputDir,"0".repeat(64))).toThrow(/digest/);
    const report = JSON.parse(readFileSync(join(outputDir,"report.json"),"utf8"));
    const trial = report.trials[0];
    writeFileSync(join(outputDir,trial.id+".receipt.json"),"{}");
    expect(() => verifiedHarnessTable(outputDir,hash)).toThrow(/changed/);
    const absent = join(dir,"unavailable");
    await runHarnessComparison({manifestPath,outputDir:absent,allowAdapterExecution:false});
    expect(verifiedHarnessTable(absent,sha256Hex(readFileSync(join(absent,"report.json")))).table[0]).toMatchObject({unavailable:1,pass:0,fail:0});
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
