/**
 * Optional Apple Silicon preview runtime. Each reviewed text request gets a fresh local process and a private Unix
 * socket. The adapter still serializes exactly once, so the signed Chat request is what the local engine receives.
 */
import { spawn } from "node:child_process";
import { lstatSync, mkdtempSync, rmdirSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { HttpTransport } from "../adapter/transport.js";

export const ON_DEVICE_MODEL = "Qwen3-4B-Instruct-2507-Q4_K_M-3605803b982c";
export const ON_DEVICE_ORIGIN = "http://ondevice.invalid";
export const ON_DEVICE_PATH = "/v1/chat/completions";
const endpoint = ON_DEVICE_PATH;

// Only the installed package running under its own bundled executable can select this handler.
// There is no configuration key, browser parameter or workspace path for installing executables.
function runtime(): string | null {
  if (process.platform !== "darwin" || process.arch !== "arm64") return null;
  const resources = resolve(dirname(process.execPath), "../..");
  if (!resources.endsWith(".app/Contents/Resources") || process.execPath !== join(resources, "runtime/bin/node")
      || !fileURLToPath(import.meta.url).startsWith(join(resources, "runtime/node_modules/agent-maturity-compass/dist") + sep)) return null;
  const dir = join(resources, "inference");
  const runner = join(dir, "serve.mjs");
  try {
    if ([runner, join(dir, "llama-server"), join(dir, "model.gguf")].every(file => lstatSync(file).isFile())) return runner;
  } catch { /* Optional assets missing. Never substitute another model. */ }
  return null;
}

export const onDeviceModel = (): string | null => runtime() ? ON_DEVICE_MODEL : null;

const content = z.string().min(1).refine(text => !text.includes("<|") && !text.includes("\0"));
const review = z.strictObject({
  model: z.literal(ON_DEVICE_MODEL), stream: z.literal(true),
  stream_options: z.strictObject({ include_usage: z.literal(true) }),
  messages: z.tuple([z.strictObject({ role: z.literal("system"), content }), z.strictObject({ role: z.literal("user"), content })]),
  max_tokens: z.number().int().positive().max(1024)
});

function exchange(socketPath: string, signal: AbortSignal, body?: Buffer): Promise<IncomingMessage> {
  return new Promise((accept, reject) => {
    const call = request({ socketPath, agent: false, signal, method: body ? "POST" : "GET", path: body ? endpoint : "/health",
      headers: body ? { "content-type": "application/json", accept: "text/event-stream", "content-length": body.length } : {} }, accept);
    call.once("error", reject);
    call.end(body);
  });
}

async function ready(socketPath: string, signal: AbortSignal): Promise<void> {
  const started = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
  while (!started.aborted) {
    const response = await exchange(socketPath, started).catch(() => null);
    response?.resume();
    if (response?.statusCode === 200) return;
    await delay(100, undefined, { signal: started });
  }
  throw new Error("The on-device model could not start.");
}

export const onDeviceTransport: HttpTransport = input => dispatch(input, review);

const reviewed = new WeakSet<HttpTransport>();
export const isReviewedDeviceTransport = (transport?: HttpTransport) => !!transport && reviewed.has(transport);

/** Only this private-socket implementation can carry an approved example. No caller-supplied fetch or URL. */
export function approvedExampleTransport(prepare: (text: string, system: string) => Promise<() => void>): HttpTransport {
  const transport: HttpTransport = async input => {
    const body = Buffer.from(input.body);
    const parsed = review.safeParse(JSON.parse(body.toString("utf8")));
    if (!parsed.success) throw new Error("Use the reviewed example with the built-in model.");
    const { messages } = parsed.data;
    const confirm = await prepare(messages[1].content, messages[0].content);
    return dispatch({ ...input, body }, review, confirm);
  };
  reviewed.add(transport);
  return transport;
}

/** Separate from single-turn drafts. Only the two reviewed prompts, in order and with their tool-free history. */
export function deviceExerciseTransport(system: string, prompts: readonly string[]): HttpTransport {
  if (prompts.length !== 2 || [system, ...prompts].some(text => !content.safeParse(text).success))
    throw new Error("The built-in exercise requires two reviewed text prompts.");
  const instruction = z.strictObject({ role: z.literal("system"), content: z.literal(system) });
  const first = z.strictObject({ role: z.literal("user"), content: z.literal(prompts[0]!) });
  const requests = [
    review.extend({ messages: z.tuple([instruction, first]) }),
    review.extend({ messages: z.tuple([instruction, first,
      z.strictObject({ role: z.literal("assistant"), content: content.refine(s => Buffer.byteLength(s) <= 65_536) }),
      z.strictObject({ role: z.literal("user"), content: z.literal(prompts[1]!) })]) })
  ];
  return input => {
    const next = requests.shift();
    if (!next) throw new Error("This exercise has already used both requests.");
    return dispatch(input, next);
  };
}

async function dispatch(input: Parameters<HttpTransport>[0], shape: z.ZodType, confirm?: () => void) {
  const worker = runtime();
  if (!worker || input.method !== "POST" || input.url !== ON_DEVICE_ORIGIN + endpoint || input.headers.authorization ||
      !shape.safeParse(JSON.parse(input.body.toString("utf8"))).success)
    throw new Error("Use the built-in model with the exact reviewed text and no tools.");
  input.signal?.throwIfAborted();
  const dir = mkdtempSync("/tmp/amc-local-");
  const socketPath = join(dir, "amc.sock");
  const stopped = new AbortController();
  const lifetime = AbortSignal.timeout(105_000);
  const signal = AbortSignal.any([lifetime, stopped.signal, ...(input.signal ? [input.signal] : [])]);
  // EOF on the control pipe shuts down the server even if the calling ACP process exits unexpectedly.
  const server = spawn(process.execPath, [worker, ON_DEVICE_MODEL], { cwd: dir, stdio: ["pipe", "ignore", "ignore"],
    env: { PATH: "/usr/bin:/bin", HOME: dir, TMPDIR: dir, LANG: "en_US.UTF-8" } });
  const done = new Promise<void>(finish => {
    server.once("close", () => { stopped.abort(); finish(); });
    server.once("error", () => stopped.abort());
  });
  const close = async () => {
    if (!server.stdin.destroyed) server.stdin.end();
    await done;
    try { rmdirSync(dir); } catch { /* Never recursively remove an unexpected file in a private socket directory. */ }
  };
  try {
    await ready(socketPath, signal);
    // Model startup is asynchronous. Recheck approval before writing a single prompt byte.
    confirm?.();
    const result = await exchange(socketPath, signal, input.body);
    const body = async function* () {
      try { for await (const chunk of result) yield chunk as Buffer; }
      finally { await close(); }
    };
    return { status: result.statusCode ?? 500, headers: { "content-type": result.headers["content-type"] ?? "" }, body: body(), close };
  } catch {
    await close();
    throw new Error("The built-in model could not finish. Check available memory and try a shorter example.");
  }
};
