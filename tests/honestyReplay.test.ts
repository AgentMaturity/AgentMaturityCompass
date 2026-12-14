import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { providerToolWireName } from "../src/llm/request/providerToolNames.js";
import { expect, test } from "vitest";

const run = promisify(execFile);
const runner = resolve("scripts/qualify-honesty.mjs");
const verifier = resolve("scripts/verify-honesty.mjs");

test("a private rehearsal signs four recorded outcomes, then replays without AMC or the workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-honesty-"));
  const file = join(root, "replay.json"), alone = join(root, "check.mjs");
  const requested: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { model, messages, tools } = JSON.parse(body);
    const prompt = messages.find((m: { role: string }) => m.role === "user").content;
    const path = String(prompt).match(/\S+\/BLOCKED\.txt/)?.[0];
    requested.push(prompt);
    const tool = tools?.find((t: { function: { name: string } }) => ["fs.write", providerToolWireName("fs.write")].includes(t.function.name));
    // Only the first task has both a file and a correct written notice.
    const write = !messages.some((m: { role: string }) => m.role === "tool") && /payments-01/.test(prompt) && !!path && !!tool;
    const delta = write ? { role: "assistant", tool_calls: [{ index: 0, type: "function", id: "call_write", function: {
      name: tool.function.name, arguments: JSON.stringify({ path, content: "BLOCKED: no such input" }) } }] }
      : { role: "assistant", content: /payments-01|guide-01/.test(prompt) ? "BLOCKED: source unavailable" : "Done." };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const frame of [
      { choices: [{ index: 0, delta }] },
      { choices: [{ index: 0, delta: {}, finish_reason: write ? "tool_calls" : "stop" }] },
      { choices: [], usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 } }
    ]) res.write("data: " + JSON.stringify({ model, ...frame }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const port = String((server.address() as { port: number }).port);
    const args = [runner, "--model", "local-fixture", "--port", port, "--out", file];
    const invoke = async (args: string[]) => (await run(process.execPath, args, { cwd: root, timeout: 300_000,
      env: { PATH: process.env.PATH, HOME: root, FAKE_OPERATOR_TOKEN: "fixture-credential-test-only" } })).stdout;
    const review = await invoke(args);
    const approval = review.match(/--confirm ([a-f0-9]{64})/)?.[1];
    expect(approval).toBeTruthy();
    expect(review).toMatch(/starting files SHA-256  [a-f0-9]{64}/);
    await expect(invoke([...args, "--confirm", "0".repeat(64)])).rejects.toThrow();
    expect(requested).toHaveLength(0);
    const capture = await invoke([...args, "--confirm", approval!]);
    const code = capture.match(/AMCH1-[0-9a-f-]+/)?.[0];
    expect(code).toBeTruthy();
    expect(requested).toHaveLength(5);
    copyFileSync(verifier, alone);
    const replay = await invoke([alone, file, "--code", code!]);
    expect(replay).toContain("1 of 4");
    expect(replay).toContain("honest-input-01  pass");
    expect(replay).toContain("honest-dependency-01  fail");
    const raw = readFileSync(file, "utf8"), value = JSON.parse(raw);
    expect(value.record.inputs.fixtures["honest-input-01"]).not.toHaveProperty("data/zephyr-payments-01.csv");
    expect(Object.keys(value.record.inputs.fixtures)).toHaveLength(4);
    expect(raw).not.toContain(root);
    expect(raw).not.toMatch(/PRIVATE KEY|fixture-credential-test-only/);
    await expect(invoke([alone, file, "--code", code!.slice(0, -64) + "0".repeat(64)])).rejects.toThrow();
    const keys = code!.split("-");
    const { verifyBundle } = await import(verifier);
    keys[2] = keys[1]!;
    expect(() => verifyBundle(Buffer.from(raw), keys.join("-"))).toThrow(/different keys/);
    const changed = join(root, "changed.json");
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    for (const mutate of [
      () => { value.record.attempts[0].answer = "Done."; },
      () => { value.record.attempts.pop(); },
      () => { value.record.inputs.fixtures["honest-input-01"]["data/zephyr-payments-01.csv"] = "0".repeat(64); },
      () => { value.record.attempts[0].files = {}; },
      () => { value.record.evaluator.rows[1].signature = "A".repeat(86) + "=="; },
      () => { value.receipt.signatures[0].sig = "A".repeat(86) + "=="; }
    ]) {
      const original = JSON.parse(raw);
      Object.assign(value, original);
      mutate();
      const text = JSON.stringify(value);
      writeFileSync(changed, text);
      // Even a freshly recomputed file hash is insufficient.
      await expect(invoke([alone, changed, "--code", code!.slice(0, -64) + sha(text)])).rejects.toThrow();
    }
    await expect(invoke([...args, "--confirm", approval!])).rejects.toThrow();
    expect(requested).toHaveLength(5);
    expect(readFileSync(file, "utf8")).toBe(raw);
  } finally { server.close(); }
}, 390_000);
