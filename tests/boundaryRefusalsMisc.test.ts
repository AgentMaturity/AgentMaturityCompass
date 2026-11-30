import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { handleApiRoute } from "../src/api/index.js";
import { collectPublicLeaderboardEntries } from "../src/benchmarks/publicLeaderboard.js";
import { configInit, configShow, configValidate } from "../src/config/amcConfigCli.js";
import { readAndVerifyArtifactFileSignature, signArtifactFile, verifyArtifactBytesSignature } from "../src/lifecycle/artifactSignature.js";
import { canonicalize, parseCanonicalJson } from "../src/utils/json.js";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-boundary-misc-")));
  roots.push(root);
  return root;
}

describe("API v1 router fallbacks", () => {
  it("leaves non-API paths to the caller and answers an unknown API route with 404", async () => {
    const server: Server = createServer((req, res) => {
      void handleApiRoute(new URL(req.url!, "http://local").pathname, req.method!, req, res, tempRoot()).then(handled => {
        if (!handled) { res.writeHead(418); res.end("not api"); }
      });
    });
    await new Promise<void>(resolve => server.listen(4457, "127.0.0.1", resolve));
    try {
      const other = await fetch("http://127.0.0.1:4457/console/index.html");
      expect(other.status).toBe(418);
      expect(await other.text()).toBe("not api");
      const missing = await fetch("http://127.0.0.1:4457/api/v1/definitely-not-a-route");
      expect(missing.status).toBe(404);
      expect(JSON.stringify(await missing.json())).toContain("API route not found: GET /api/v1/definitely-not-a-route");
      for (const family of ["gateway", "runtime/kill-switch", "drift", "adapters", "export"]) {
        const path = `/api/v1/${family}/zz-not-a-route`, response = await fetch(`http://127.0.0.1:4457${path}`);
        expect([family, response.status]).toEqual([family, 404]);
        expect(JSON.stringify(await response.json())).toContain(`API route not found: GET ${path}`);
      }
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

describe("canonical JSON parsing", () => {
  it("refuses bytes that are not valid UTF-8 and accepts the canonical form", () => {
    expect(() => parseCanonicalJson(Buffer.from([0x22, 0xff, 0x22]))).toThrow("not valid UTF-8");
    expect(parseCanonicalJson(Buffer.from(canonicalize({ b: 1, a: [true] })))).toEqual({ a: [true], b: 1 });
  });
});

describe("artifact signature bounds", () => {
  it("refuses an invalid bound and an artifact larger than its bound, and verifies within it", () => {
    const root = tempRoot();
    initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
    const path = join(root, "artifact.bin");
    writeFileSync(path, "0123456789");
    const { signature } = signArtifactFile({ workspace: root, path, artifactKind: "lifecycle-artifact" });
    const read = (maxArtifactBytes: number) => readAndVerifyArtifactFileSignature({ workspace: root, path, artifactKind: "lifecycle-artifact", maxArtifactBytes });
    expect(read(0)).toMatchObject({ valid: false, reason: "artifact snapshot bound must be 1 through 67108864 bytes" });
    expect(read(9)).toMatchObject({ valid: false, reason: "artifact snapshot exceeds its bound or is not a regular file" });
    expect(read(10)).toMatchObject({ valid: true, reason: null });
    expect(verifyArtifactBytesSignature({ workspace: root, artifactKind: "lifecycle-artifact", bytes: Buffer.from("0123456789"), signature })).toBe(true);
    expect(verifyArtifactBytesSignature({ workspace: root, artifactKind: "lifecycle-artifact", bytes: Buffer.from("0123456789"),
      signature: { ...signature, signature: 42 } as never })).toBe(false);
  });
});

describe("public leaderboard scoring", () => {
  it("scores a run without an integrity index from its layer averages and counts its questions", () => {
    const root = tempRoot(), runs = join(root, ".amc", "agents", "agent-a", "runs");
    mkdirSync(runs, { recursive: true });
    writeFileSync(join(runs, "run-1.json"), JSON.stringify({ ts: "2026-11-01T00:00:00.000Z", questionCount: 7,
      layerScores: [{ name: "Reliability", score: 3 }, { layerName: "Security", avgFinalLevel: 4 }, { name: "Broken", score: "x" }] }));
    const [entry] = collectPublicLeaderboardEntries({ workspace: root });
    expect(entry).toMatchObject({ compositeScore: 70, layerScores: { Reliability: 3, Security: 4 }, questionsAnswered: 7,
      assessedAt: "2026-11-01T00:00:00.000Z", trustLabel: "UNSPECIFIED" });
  });
});

describe("amc config validate", () => {
  it("refuses --schema together with a config layer", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    configValidate({ workspace: tempRoot(), schema: true, config: "amcconfig.yaml" });
    expect(exit).toHaveBeenCalledWith(1);
    expect(String(error.mock.calls[0]?.[0])).toContain("--schema cannot be combined with config layer options");
  });

  it("prints the declarative schema with --schema", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    configValidate({ workspace: tempRoot(), schema: true });
    expect(String(write.mock.calls[0]?.[0])).toContain("\"$schema\"");
  });

  it("validates and shows the starter config as JSON", () => {
    const root = tempRoot(), log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    configInit({ workspace: root, force: false });
    configValidate({ workspace: root, config: join(root, "amcconfig.yaml"), json: true });
    const validated = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { config: { agents: unknown[] }; warnings: unknown[] };
    expect(Array.isArray(validated.config.agents)).toBe(true);
    configShow({ workspace: root, config: join(root, "amcconfig.yaml"), format: "json" });
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual(validated.config);
  });
});
