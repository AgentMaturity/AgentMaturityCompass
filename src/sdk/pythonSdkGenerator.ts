/**
 * Python SDK Generator
 *
 * Bundle the same Python SDK as the source distribution. The explicit file list
 * prevents local environments, caches and credentials from entering the package.
 */

import { BRIDGE_MODEL_ROUTES, matchBridgeRoute } from "../bridge/bridgeModelRouter.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

export interface PythonSdkFile {
  path: string;
  content: string;
  description: string;
}

export interface PythonSdkPackage {
  packageName: string;
  version: string;
  files: PythonSdkFile[];
  installCommand: string;
  testCommand: string;
}

/**
 * Generate the complete Python SDK package.
 * Use the canonical sdk/python tree in source and the same files bundled with the CLI.
 */
export function generatePythonSdkPackage(sdkDir?: string): PythonSdkPackage {
  const bundled = import.meta.url.endsWith("/pythonSdkGenerator.ts") ? "../../sdk/python/" : "./python/";
  const baseDir = sdkDir ?? fileURLToPath(new URL(bundled, import.meta.url));
  const files: PythonSdkFile[] = [];

  const sourceFiles = [
    { name: "amc_sdk/__init__.py", description: "Public agent imports" },
    { name: "amc_sdk/approval_watch.py", description: "Watching for a question that waits" },
    { name: "amc_sdk/ask.py", description: "One question to an AI" },
    { name: "amc_sdk/client.py", description: "Agent client" },
    { name: "amc_sdk/execution.py", description: "Execution status" },
    { name: "amc_sdk/industry.py", description: "Industry packs" },
    { name: "amc_sdk/mcp_status.py", description: "Tool server status" },
    { name: "amc_sdk/proof.py", description: "Evidence verification" },
    { name: "amc_sdk/py.typed", description: "Agent typing marker" },
    { name: "BRIDGE.md", description: "Bridge integration guide" },
    { name: "amc_client/__init__.py", description: "Public Bridge imports" },
    { name: "amc_client/client.py", description: "Bridge client" },
    { name: "amc_client/middleware.py", description: "FastAPI, Flask and LangChain adapters" },
    { name: "amc_client/py.typed", description: "Python typing marker" },
    { name: "amc_middleware.py", description: "Compatible middleware imports" },
    { name: "README.md", description: "Install and connect" },
    { name: "pyproject.toml", description: "Package metadata and dependencies" },
    { name: "tests/test_amc_client.py", description: "Unit tests for the Python SDK" },
  ];

  for (const sf of sourceFiles) {
    // A missing source file fails the generation. The previous fallback emitted
    // a one-line comment as the file's content, so a broken path produced a
    // "pip-installable package" of empty stubs and reported success — a package
    // generator must never fabricate the package it claims to have read.
    let content: string;
    try {
      content = readFileSync(join(baseDir, sf.name), "utf-8");
    } catch (error) {
      throw new Error(
        `python-sdk generation failed: cannot read ${join(baseDir, sf.name)} (${String(error)})`
      );
    }
    files.push({ path: sf.name, content, description: sf.description });
  }

  return {
    packageName: "amc-sdk",
    version: "0.2.0",
    files,
    installCommand: "python -m pip install .",
    testCommand: "python -I -m pytest tests/test_amc_client.py -v",
  };
}

/** Write the bundled files only into a new directory. A failed export can
 * leave a partial directory, so a retry must choose a new name. */
export function exportPythonSdk(destination: string) {
  const pkg = generatePythonSdkPackage();
  const location = resolve(destination);
  try {
    mkdirSync(location, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("That location already exists. Choose a new folder name.");
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Create the parent directory first. Choose a new folder inside it.");
    throw error;
  }
  for (const dir of ["amc_sdk", "amc_client", "tests"]) mkdirSync(join(location, dir), { mode: 0o700 });
  for (const file of pkg.files) writeFileSync(join(location, file.path), file.content, { flag: "wx", mode: 0o600 });
  return pkg;
}

/**
 * List the endpoints covered by the Python SDK.
 */
export function listPythonSdkEndpoints(): Array<{
  method: string;
  path: string;
  sdkMethod: string;
  provider: string;
}> {
  return [
    { method: "POST", path: "/bridge/openai/v1/chat/completions", sdkMethod: "openai_chat", provider: "OpenAI" },
    { method: "POST", path: "/bridge/openai/v1/responses", sdkMethod: "openai_responses", provider: "OpenAI" },
    { method: "POST", path: "/bridge/openai/v1/batches", sdkMethod: "openai_batches", provider: "OpenAI" },
    { method: "POST", path: "/bridge/openai/v1/embeddings", sdkMethod: "openai_embeddings", provider: "OpenAI" },
    { method: "POST", path: "/bridge/openai/v1/images/generations", sdkMethod: "openai_images", provider: "OpenAI" },
    { method: "POST", path: "/bridge/openai/v1/audio/speech", sdkMethod: "openai_audio_speech", provider: "OpenAI" },
    { method: "POST", path: "/bridge/anthropic/v1/messages", sdkMethod: "anthropic_messages", provider: "Anthropic" },
    { method: "POST", path: "/bridge/gemini/v1beta/models/{model}:generateContent", sdkMethod: "gemini_generate_content", provider: "Gemini" },
    { method: "POST", path: "/bridge/openrouter/v1/chat/completions", sdkMethod: "openrouter_chat", provider: "OpenRouter" },
    { method: "POST", path: "/bridge/xai/v1/chat/completions", sdkMethod: "xai_chat", provider: "xAI" },
    { method: "POST", path: "/bridge/local/v1/chat/completions", sdkMethod: "local_chat", provider: "Local" },
    { method: "POST", path: "/bridge/telemetry", sdkMethod: "report_telemetry", provider: "Telemetry" },
    { method: "POST", path: "/bridge/evidence", sdkMethod: "report_evidence", provider: "Evidence" },
  ];
}

/**
 * How much of the Bridge the generated Python SDK actually reaches.
 *
 * THIS USED TO BE A TAUTOLOGY. The denominator was a hardcoded list of eight
 * paths sitting twenty lines below `listPythonSdkEndpoints`, which returned the
 * same eight — so `coverage` was 8/8 and could not be anything else, and
 * `docs/SDK.md` published it as "100% Bridge endpoint coverage".
 *
 * The denominator now comes from the router (`BRIDGE_MODEL_ROUTES`), which is
 * where the answer lives. New routes appear as missing until the SDK adds a
 * matching method. The result measures route coverage only.
 *
 * `outsideModelRouter` is the other direction: SDK endpoints the model router
 * does not match. That is NOT the same as "broken" — `/bridge/telemetry` lands
 * there and is served perfectly well by `bridgeServer.ts`, just not as a model
 * proxy. Naming it `unroutable` would have replaced one false claim with
 * another, in the opposite direction. What it is good for is catching an
 * endpoint that belongs to neither set, which is how a generated method that
 * 404s would show up.
 */
export function validatePythonSdkCoverage(): {
  covered: string[];
  missing: string[];
  outsideModelRouter: string[];
  coverage: number;
} {
  const sdkEndpoints = listPythonSdkEndpoints().map((endpoint) => endpoint.path);

  // A `{model}` placeholder is the SDK's template for a path parameter, so it is
  // filled with the router's own sample before being asked whether it routes.
  const concrete = (path: string): string =>
    path.replace("{model}", "gemini-1.5-pro");

  const covered = BRIDGE_MODEL_ROUTES.filter((route) =>
    sdkEndpoints.some((endpoint) => concrete(endpoint) === route)
  );
  const missing = BRIDGE_MODEL_ROUTES.filter((route) => !covered.includes(route));
  // Served elsewhere or not at all — this function cannot tell which, and says
  // so rather than guessing. Enumerating everything `bridgeServer` serves is a
  // different job from asking what the model router proxies.
  const outsideModelRouter = sdkEndpoints.filter(
    (endpoint) => matchBridgeRoute(concrete(endpoint)) === null
  );

  return {
    covered: [...covered],
    missing,
    outsideModelRouter,
    coverage: covered.length / BRIDGE_MODEL_ROUTES.length
  };
}
