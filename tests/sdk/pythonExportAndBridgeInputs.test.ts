import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { AMCClient } from "../../src/sdk/amcClient.js";
import { createOpenAIFetchTransport, instrumentOpenAIClient } from "../../src/sdk/integrations/openai.js";
import { exportPythonSdk } from "../../src/sdk/pythonSdkGenerator.js";
import { parseBlobIndex } from "../../src/storage/blobs/blobSchema.js";

test("Python export preserves package bytes, requires a parent and refuses to overwrite local edits", () => {
  const root = mkdtempSync(join(tmpdir(), "sdk-export-")), destination = join(root, "python");
  try {
    expect(() => exportPythonSdk(join(destination, "child"))).toThrow("Create the parent directory first");
    const result = exportPythonSdk(destination);
    expect(result.packageName).toBe("amc-sdk");
    for (const name of ["amc_sdk/client.py", "amc_client/py.typed", "pyproject.toml", "tests/test_amc_client.py"]) {
      const file = join(destination, name);
      expect(readFileSync(file).equals(readFileSync(join("sdk/python", name)))).toBe(true);
      expect(statSync(file).mode & 0o077).toBe(0);
    }
    const edited = join(destination, "pyproject.toml");
    writeFileSync(edited, "local edits");
    expect(() => exportPythonSdk(destination)).toThrow("That location already exists");
    expect(readFileSync(edited, "utf8")).toBe("local edits");
    expect(() => exportPythonSdk(join(edited, "child"))).toThrow(expect.objectContaining({ code: "ENOTDIR" }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("OpenAI transport rejects broken JSON before sending and sends only file labels in form data", async () => {
  const sent: unknown[] = [];
  const client = new AMCClient({ bridgeUrl: "http://127.0.0.1", token: "", fetchImpl: async (url, init) => {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    return Response.json({ accepted: true });
  } });
  const transport = createOpenAIFetchTransport(client);
  await expect(transport("/responses", { body: "{" })).rejects.toMatchObject({ code: "INVALID_JSON" });
  expect(sent).toEqual([]);
  const form = new FormData();
  form.set("prompt", "a garden");
  form.set("photo", new Blob(["private bytes"]), "garden.png");
  await transport("/images/generations", { body: form });
  await transport(new URL("http://localhost/v1/embeddings"), { body: new URLSearchParams({ input: "sample" }) });
  await transport(new Request("http://localhost/v1/responses"));
  expect(sent).toEqual([
    { url: "http://127.0.0.1/bridge/openai/v1/images/generations", body: { prompt: "a garden", photo: "[binary:garden.png]" } },
    { url: "http://127.0.0.1/bridge/openai/v1/embeddings", body: { input: "sample" } },
    { url: "http://127.0.0.1/bridge/openai/v1/responses", body: {} }
  ]);
  const wrapped = instrumentOpenAIClient({ chat: { completions: null }, audio: { speech: null }, images: null, responses: null }, client);
  expect(wrapped.chat.completions).toBeNull();
  expect(wrapped.audio.speech).toBeNull();
  expect(wrapped.images).toBeNull();
  expect(wrapped.responses).toBeNull();
});

test("blob index keeps legacy key version zero and rejects ambiguous or unfinished appends", () => {
  const hash = "a".repeat(64);
  const row = JSON.stringify({ v: 1, blobId: "first", keyVersion: 0, ts: 1, path: "first.bin", encryptedBytes: 10, payloadSha256: hash, hash });
  expect(parseBlobIndex(null)).toEqual([]);
  expect(parseBlobIndex(row + "\n")).toMatchObject([{ blobId: "first", keyVersion: 0, prev: "" }]);
  expect(() => parseBlobIndex(row)).toThrow("incomplete row");
  expect(() => parseBlobIndex(row + "\n" + row + "\n")).toThrow("occurs twice");
  expect(() => parseBlobIndex(row + "\n\n")).toThrow("Empty or oversized");
  expect(() => parseBlobIndex(" ".repeat(4096) + row + "\n")).toThrow("Empty or oversized");
});
