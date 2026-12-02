import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPatchTool } from "../src/tools/builtin/applyPatchTool.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { lsTool } from "../src/tools/builtin/lsTool.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { searchTools } from "../src/tools/builtin/searchTools.js";
import { coerceToolArguments } from "../src/tools/toolArguments.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";

/**
 * Rule 4 comparison for HP-13 and HP-14. `base-verdicts.json` was produced by running this corpus through the build of
 * integration commit 13a744a4a (generator: work/lanes-1118/edit/scripts/run-corpus.mjs, base dist snapshot in that lane's
 * sandbox). Every call that succeeded there gives byte-identical output and file bytes here; every call refused there
 * for any reason other than "the text was not there exactly" or "the arguments drifted from the schema" is still refused
 * and leaves the file as it was.
 */
interface Case { id: string; kind: string; file: string; args?: Record<string, unknown>; patch?: string; tool?: string; read?: boolean; path?: string; bytesBase64?: string }
interface Verdict { ok: boolean; output: string; after: string; coercions: unknown[] }
const fixtures = join(import.meta.dirname, "fixtures", "hp13-edit");
const corpus = JSON.parse(readFileSync(join(fixtures, "corpus.json"), "utf8")) as { files: Record<string, string>; cases: Case[] };
const base = JSON.parse(readFileSync(join(fixtures, "base-verdicts.json"), "utf8")) as Record<string, Verdict>;
/** Refusals the lane may turn into successes: no exact occurrence (HP-13) and schema drift (HP-14). */
const LANE_REASON = /^(edit \d+ of \d+: )?no occurrence of that text|does not match the file|arguments do not match the published schema/;

async function runCase(c: Case): Promise<Verdict> {
  const root = mkdtempSync(join(tmpdir(), "amc-hp13-cmp-")), ws = join(root, "ws");
  mkdirSync(ws);
  try {
    writeFileSync(join(ws, "f.txt"), c.bytesBase64 !== undefined ? Buffer.from(c.bytesBase64, "base64") : Buffer.from(corpus.files[c.file]!, "utf8"));
    const ledger = new ReadBeforeEditLedger(), registry = new ToolRegistry();
    for (const tool of fsTools({ ledger })) registry.define(tool);
    registry.define(applyPatchTool({ ledger }));
    registry.define(lsTool());
    for (const tool of searchTools()) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: ws });
    const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "a", arguments: args, requestedMode: "EXECUTE" });
    if (c.read !== false) await run("fs.read", { path: "f.txt" });
    const name = c.kind === "fs.edit" ? "fs.edit" : c.kind === "apply_patch" ? "apply_patch" : c.tool!;
    const args = c.kind === "fs.edit" ? { path: c.path ?? "f.txt", ...c.args } : c.kind === "apply_patch" ? { patch: c.patch } : c.args!;
    // The loop's step (HP-14): coercion before anything else reads the call.
    const coerced = coerceToolArguments(registry.visible("a").get(name), args);
    const outcome = await run(name, coerced?.arguments ?? args);
    // HL-19 added a stale-read line to every applied edit after the base build froze these verdicts; it is stripped here
    // rather than rewriting the frozen fixture, and fsToolsParity/applyPatchTool assert the line itself.
    const clean = (text: string) => text.replace(/\n\[amc: earlier fs\.read output of .* in this conversation is stale; the file is now sha256 [0-9a-f]{64}\]/g, "")
      .split(realpathSync(ws)).join("/private<ws>").split(ws).join("<ws>").split(root).join("<base>");
    return { ok: outcome.ok, output: clean(outcome.output), after: readFileSync(join(ws, "f.txt")).toString("base64"), coercions: [...(coerced?.coercions ?? [])] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("HP-13/HP-14 against the base build's verdicts", () => {
  it("covers every corpus case", () => {
    expect(Object.keys(base).sort()).toEqual(corpus.cases.map((c) => c.id).sort());
  });

  for (const c of corpus.cases) {
    const was = base[c.id]!;
    it(`${c.id}: ${was.ok ? "same output and bytes as base" : LANE_REASON.test(was.output) ? "may now apply" : "still refused"}`, async () => {
      const now = await runCase(c);
      if (was.ok) {
        expect(now).toEqual({ ok: was.ok, output: was.output, after: was.after, coercions: [] });
      } else if (!LANE_REASON.test(was.output)) {
        expect(now.ok).toBe(false);
        expect(now.after).toBe(was.after);
      }
    });
  }

  it("the drift and canonical cases the lane is for now apply", async () => {
    const applied = ["lf-find-on-crlf", "trailing-ws-missing", "nfc-find-on-nfd", "straight-on-curly", "space-on-nbsp", "final-newline-missing",
      "spaces-on-tab", "tab-on-spaces", "multi-one-canonical", "bom-lf-find", "mixed-eol-lf-find", "patch-curly", "patch-nbsp",
      "read-offset-string", "read-offset-null", "edit-aliases", "write-alias"];
    const results = await Promise.all(applied.map(async (id) => [id, (await runCase(corpus.cases.find((c) => c.id === id)!)).ok] as const));
    expect(results.filter(([, ok]) => !ok)).toEqual([]);
    // grep's search runs in a worker built into dist; here the coercion itself is checked.
    expect((await runCase(corpus.cases.find((c) => c.id === "grep-bool-string")!)).coercions).toEqual([{ field: "caseInsensitive", from: "string", to: "boolean" }]);
  });

  it("refusals the lane must keep stay refused", async () => {
    const kept = ["ambiguous-canonical", "replaceall-canonical", "canonical-equal-replace", "unread-canonical", "patch-tab", "read-offset-fraction",
      "read-offset-leading-zero", "read-path-number", "read-path-null", "grep-bool-yes", "grep-path-null", "edit-edits-json-string",
      "edit-edits-single-object", "edit-find-number", "edit-unread-coerced", "write-content-number", "ls-max-array", "edit-alias-replace-all", "secret-not-found", "not-found"];
    const results = await Promise.all(kept.map(async (id) => [id, await runCase(corpus.cases.find((c) => c.id === id)!)] as const));
    expect(results.filter(([, now]) => now.ok).map(([id]) => id)).toEqual([]);
    expect(results.filter(([id, now]) => now.after !== base[id]!.after).map(([id]) => id)).toEqual([]);
  });
});
