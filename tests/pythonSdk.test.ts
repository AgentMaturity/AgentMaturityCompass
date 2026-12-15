import { describe, expect, test } from "vitest";
import { BRIDGE_MODEL_ROUTES } from "../src/bridge/bridgeModelRouter.js";
import {
  generatePythonSdkPackage,
  listPythonSdkEndpoints,
  validatePythonSdkCoverage,
} from "../src/sdk/pythonSdkGenerator.js";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const SDK_DIR = join(__dirname, "..", "sdk", "python");

function packageFile(path: string) {
  const file = generatePythonSdkPackage(SDK_DIR).files.find(entry => entry.path === path);
  if (!file) throw new Error("Missing Python SDK file " + path);
  return file;
}

// ---------------------------------------------------------------------------
// Python SDK Package Generation
// ---------------------------------------------------------------------------
describe("Python SDK package generation", () => {
  test("the compiled CLI exports the same Python SDK as the checkout into a fresh folder and refuses a repeat", () => {
    const root = mkdtempSync(join(tmpdir(), "amc-python-cli-"));
    try {
      const run = () => spawnSync(process.execPath, [resolve("dist/amc.js"), "python-sdk", "--out", "bridge client"],
        { cwd: root, env: { ...process.env, HOME: root, AMC_HOME: root }, encoding: "utf8" });
      const result = run();
      expect(result.status, result.stderr).toBe(0);
      const pkg = generatePythonSdkPackage(SDK_DIR);
      expect(result.stdout).toContain("amc-sdk");
      expect(result.stdout).toContain("pip install");
      const dir = join(root, "bridge client");
      for (const file of pkg.files) expect(readFileSync(join(dir, file.path), "utf8"), file.path).toBe(file.content);
      for (const item of ["README.md", "pyproject.toml", "amc_client/py.typed", "amc_client/__init__.py", "amc_middleware.py",
        "amc_sdk/py.typed", "amc_sdk/__init__.py", "amc_sdk/client.py", "amc_sdk/proof.py", "BRIDGE.md"]) {
        expect(pkg.files.map(file => file.path)).toContain(item);
      }
      const readme = join(dir, "README.md");
      expect(readFileSync(readme, "utf8")).toContain("from amc_sdk import AmcAgent");
      expect(packageFile("BRIDGE.md").content).toContain("from amc_client import AMCClient");
      writeFileSync(readme, "Keep my changes");
      const duplicate = run();
      expect(duplicate.status).not.toBe(0);
      expect(duplicate.stderr).toMatch(/already exists|choose a new/i);
      expect(readFileSync(readme, "utf8")).toBe("Keep my changes");
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 90_000);

  test("a missing source tree fails generation instead of emitting stubs", () => {
    // The old fallback packaged `# <description>` as each file's content, so a
    // broken path yielded a "pip-installable package" of comment stubs and a
    // success report. Regression: generation from a nonexistent dir must throw.
    expect(() => generatePythonSdkPackage(join(__dirname, "no-such-sdk-dir")))
      .toThrow(/cannot read/);
  });

  test("generates package with all required files", () => {
    const pkg = generatePythonSdkPackage(SDK_DIR);
    expect(pkg.packageName).toBe("amc-sdk");
    expect(pkg.version).toBe("0.2.0");
    expect(pkg.files.length).toBeGreaterThanOrEqual(5);

    const filenames = pkg.files.map((f) => f.path);
    expect(filenames).toContain("amc_client/__init__.py");
    expect(filenames).toContain("amc_client/client.py");
    expect(filenames).toContain("amc_middleware.py");
    expect(filenames).toContain("pyproject.toml");
    expect(filenames).toContain("tests/test_amc_client.py");
  });

  test("amc_client.py contains AMCClient class", () => {
    const clientFile = packageFile("amc_client/client.py");
    expect(clientFile.content).toContain("class AMCClient:");
    expect(clientFile.content).toContain("def openai_chat");
    expect(clientFile.content).toContain("def anthropic_messages");
    expect(clientFile.content).toContain("def gemini_generate_content");
    expect(clientFile.content).toContain("def openrouter_chat");
    expect(clientFile.content).toContain("def xai_chat");
    expect(clientFile.content).toContain("def local_chat");
    expect(clientFile.content).toContain("def report_telemetry");
    expect(clientFile.content).toContain("def report_output");
  });

  test("amc_client.py has self-scoring prevention", () => {
    const clientFile = packageFile("amc_client/client.py");
    expect(clientFile.content).toContain("_assert_no_self_scoring");
    expect(clientFile.content).toContain("Self-scoring detected");
  });

  test("amc_client.py has redaction function", () => {
    const clientFile = packageFile("amc_client/client.py");
    expect(clientFile.content).toContain("def redact_text");
    expect(clientFile.content).toContain("[REDACTED]");
    expect(clientFile.content).toContain("PRIVATE KEY");
  });

  test("amc_client.py has hashing function", () => {
    const clientFile = packageFile("amc_client/client.py");
    expect(clientFile.content).toContain("def hash_value");
    expect(clientFile.content).toContain("sha256");
  });

  test("amc_middleware.py has FastAPI middleware", () => {
    const mwFile = packageFile("amc_client/middleware.py");
    expect(mwFile.content).toContain("class AMCFastAPIMiddleware");
    expect(mwFile.content).toContain("ASGI middleware");
  });

  test("amc_middleware.py has Flask middleware", () => {
    const mwFile = packageFile("amc_client/middleware.py");
    expect(mwFile.content).toContain("class AMCFlaskMiddleware");
    expect(mwFile.content).toContain("before_request");
    expect(mwFile.content).toContain("after_request");
  });

  test("amc_middleware.py has LangChain callback", () => {
    const mwFile = packageFile("amc_client/middleware.py");
    expect(mwFile.content).toContain("class AMCLangChainCallback");
    expect(mwFile.content).toContain("on_llm_start");
    expect(mwFile.content).toContain("on_llm_end");
    expect(mwFile.content).toContain("on_tool_start");
    expect(mwFile.content).toContain("on_tool_end");
  });

  test("pyproject.toml has correct metadata", () => {
    const toml = packageFile("pyproject.toml");
    expect(toml.content).toContain('name = "amc-sdk"');
    expect(toml.content).toContain('version = "0.2.0"');
    expect(toml.content).toContain("requires-python");
    expect(toml.content).toContain("[project.optional-dependencies]");
    expect(toml.content).toContain("httpx");
    expect(toml.content).toContain("langchain");
    expect(toml.content).toContain("fastapi");
    expect(toml.content).toContain("flask");
  });

  test("test file has comprehensive tests", () => {
    const testFile = packageFile("tests/test_amc_client.py");
    expect(testFile.content).toContain("TestAMCBridgeResponse");
    expect(testFile.content).toContain("TestClientConstruction");
    expect(testFile.content).toContain("TestRedaction");
    expect(testFile.content).toContain("TestHashing");
    expect(testFile.content).toContain("TestSelfScoring");
    expect(testFile.content).toContain("TestHeaders");
  });

  test("package has install and test commands", () => {
    const pkg = generatePythonSdkPackage(SDK_DIR);
    expect(pkg.installCommand).toContain("pip install");
    expect(pkg.testCommand).toContain("pytest");
  });
});

// ---------------------------------------------------------------------------
// Endpoint coverage
// ---------------------------------------------------------------------------
describe("Python SDK endpoint coverage", () => {
  test("lists the eight model methods and both reporting routes", () => {
    const endpoints = listPythonSdkEndpoints();
    expect(endpoints.length).toBe(10);
  });

  test("covers all expected providers", () => {
    const providers = listPythonSdkEndpoints().map((e) => e.provider);
    expect(providers).toContain("OpenAI");
    expect(providers).toContain("Anthropic");
    expect(providers).toContain("Gemini");
    expect(providers).toContain("OpenRouter");
    expect(providers).toContain("xAI");
    expect(providers).toContain("Local");
    expect(providers).toContain("Telemetry");
  });

  test("all endpoints are POST", () => {
    for (const e of listPythonSdkEndpoints()) {
      expect(e.method).toBe("POST");
    }
  });

  test("measures coverage against the router, and it is not 100%", () => {
    // This asserted `coverage === 1` and `missing.length === 0` — which it could
    // not fail, because the denominator was a copy of the numerator sitting
    // twenty lines away in the same file. docs/SDK.md published that 1 as
    // "100% Bridge endpoint coverage".
    const validation = validatePythonSdkCoverage();

    expect(validation.covered.length + validation.missing.length).toBe(BRIDGE_MODEL_ROUTES.length);
    expect(validation.coverage).toBeCloseTo(
      validation.covered.length / BRIDGE_MODEL_ROUTES.length
    );

    // The measurement, as it stands. Pinned so that closing one of these gaps is
    // a deliberate edit here rather than a silent drift, in either direction.
    expect(validation.missing.sort()).toEqual([
      "/bridge/openai/v1/audio/speech",
      "/bridge/openai/v1/embeddings",
      "/bridge/openai/v1/images/generations"
    ]);
    expect(validation.coverage).toBeLessThan(1);

    // Served by bridgeServer, not by the model router. Not a defect — see the
    // note on `outsideModelRouter`.
    expect(validation.outsideModelRouter).toEqual(["/bridge/telemetry", "/bridge/evidence"]);
  });

  test("every endpoint the SDK generates is one the model router matches, or reporting", () => {
    // The direction that would be a real defect: a generated method whose path
    // belongs to neither the model router nor the bridge server would 404.
    const validation = validatePythonSdkCoverage();
    expect(validation.outsideModelRouter.every((path) => ["/bridge/telemetry", "/bridge/evidence"].includes(path))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Python source quality checks
// ---------------------------------------------------------------------------
describe("Python SDK source quality", () => {
  test("no hardcoded secrets in non-test source files", () => {
    const pkg = generatePythonSdkPackage(SDK_DIR);
    // Exclude test files which may contain test patterns
    const sourceFiles = pkg.files.filter((f) => !f.path.startsWith("tests/"));
    for (const f of sourceFiles) {
      expect(f.content).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    }
  });

  test("amc_client.py uses stdlib only (no external deps required)", () => {
    const clientFile = packageFile("amc_client/client.py");
    // Should use urllib.request from stdlib, not requests/httpx as hard dep
    expect(clientFile.content).toContain("urllib.request");
    // Should not have top-level import of external libs
    expect(clientFile.content).not.toMatch(/^import (requests|httpx)/m);
  });

  test("ASGI keeps evidence I/O off the event loop and reports failures", () => {
    const mwFile = packageFile("amc_client/middleware.py");
    // Should catch exceptions to prevent breaking the app
    expect(mwFile.content).toContain("except Exception:");
    expect(mwFile.content).toContain("asyncio.to_thread");
    expect(mwFile.content).toContain("AMC evidence delivery failed");
    expect(mwFile.content).not.toContain("response_body_parts");
  });

  test("__init__.py exports main classes", () => {
    const initFile = packageFile("amc_client/__init__.py");
    expect(initFile.content).toContain("AMCClient");
    expect(initFile.content).toContain("AMCBridgeResponse");
    expect(initFile.content).toContain("create_amc_client");
    expect(initFile.content).toContain("__version__");
  });
});
