import { vi } from "vitest";
import type { AMCNativeSession, AMCNativeTurn } from "../../src/sdk/nativeAgentClient.js";

const capabilities = { promptCapabilities: { image: true, audio: true }, _meta: { "dev.agentmaturity.amc": {
  orderedImageInput: "amc-image-input@2", audioInput: { format: "amc-audio-input@1", encoderId: "gemini-generate-content", encoderVersion: 2, mimeTypes: ["audio/wav"] }
} } };
const pending: Array<{ resolve(): void; reject(error: Error): void; cancel: ReturnType<typeof vi.fn>;
  steer: ReturnType<typeof vi.fn<AMCNativeTurn["steer"]>>; settled: boolean }> = [];

function turn(): AMCNativeTurn {
  let resolve!: () => void, reject!: (error: Error) => void;
  const result = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  const cancel = vi.fn(), steer = vi.fn<AMCNativeTurn["steer"]>(async () => ({ status: "consumed", turn: 1, requestEventId: "request-1" }));
  pending.push({ resolve, reject, cancel, steer, settled: false });
  return { result, cancel, steer } as unknown as AMCNativeTurn;
}
function client(runtimeCapabilities: Readonly<Record<string, unknown>>) {
  const session = { sessionId: "p10-synthetic-session", prompt: vi.fn<AMCNativeSession["prompt"]>(() => turn()),
    promptParts: vi.fn<AMCNativeSession["promptParts"]>(() => turn()), promptAudioParts: vi.fn<AMCNativeSession["promptAudioParts"]>(() => turn()),
    release: vi.fn(async () => {}) };
  const value = { capabilities: runtimeCapabilities, processClosed: false, session,
    newSession: vi.fn(async () => session), resumeSession: vi.fn(async (_sessionId: string) => session),
    close: vi.fn(async () => { value.processClosed = true; }) };
  return value;
}
const clients: ReturnType<typeof client>[] = [];

export const nativeClientFixture: {
  readonly capabilities: typeof capabilities;
  readonly clients: typeof clients;
  readonly pending: typeof pending;
  readonly client: typeof client;
} = { capabilities, clients, pending, client };
