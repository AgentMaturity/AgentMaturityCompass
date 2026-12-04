import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("source archive resolves independent pins and refuses modified original bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-source-archive-"));
  const script = fileURLToPath(new URL("../scripts/read-source-archive.mjs", import.meta.url));
  const hash = (bytes:string) => createHash("sha256").update(bytes).digest("hex");
  try {
    const raw="original source record\n", object=hash(raw), catalog=join(root,"catalog.json");
    mkdirSync(join(root,"objects")); writeFileSync(join(root,"objects",object),raw);
    const index=JSON.stringify({schema:"amc.private-evidence-archive/v1",locators:{"https://example.org/":"source:OBS-001"},objects:[{sha256:object}]});
    writeFileSync(catalog,index);
    const run=(fingerprint:string,...args:string[]) => JSON.parse(execFileSync(process.execPath,[script,"--catalog",catalog,"--expect",fingerprint,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}));
    expect(run(hash(index),"--source","source:OBS-001").locators).toEqual(["https://example.org/"]);
    expect(run(hash(index),"--object",object).sha256).toBe(object);
    expect(()=>run("a".repeat(64),"--source","source:OBS-001")).toThrow();
    writeFileSync(join(root,"objects",object),"altered");
    expect(()=>run(hash(index),"--object",object)).toThrow();
  } finally {rmSync(root,{recursive:true,force:true});}
});
