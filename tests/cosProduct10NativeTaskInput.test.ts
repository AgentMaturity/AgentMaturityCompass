import { MAX_NATIVE_AUDIO_BYTES } from "../src/attachments/nativeAudioInput.js";
import { describe, expect, test, vi } from "vitest";
import { assertQueuedInputWithinCap, assertNativeTaskData, assertNativeTaskInputCapability, dispatchNativeTaskInput, nativeTaskInputCapabilities,
  nativeTaskStartSchema, nativeTaskTurnSchema, prepareNativeTaskInput, wordsRefusal, CHAT_MAX_TEXT_BYTES, NATIVE_MESSAGE_BYTES,
  NATIVE_TASK_MAX_PARTS_BYTES } from "../src/studio/nativeTaskInput.js";
import { recordWentByItself, taskBodyHash, withByItself, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import * as audit from "../src/ops/audit.js";
import type { NativeTaskInputPart, NativeTaskPrompt, NativeTaskProvider } from "../src/studio/nativeTaskTypes.js";
import type { AMCNativeSession, AMCNativeTurn } from "../src/sdk/nativeAgentClient.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { wavBytes } from "./fixtures/nativeSignedAudio.js";

// Pure admission/SDK-dispatch regressions. Mock handles are not runtime or evidence acceptance.
const requestId = "c9b34d8c-09f5-4c4a-8057-921dc8401001";
const image = (): NativeTaskInputPart => ({ type: "image", mimeType: "image/png", data: IMAGE_PNG_BASE64 });
const audio = (): NativeTaskInputPart => ({ type: "audio", mimeType: "audio/wav", data: wavBytes().toString("base64") });
const ordered = (parts: NativeTaskInputPart[] = [image(), { type: "text", text: "" }, { type: "text", text: " after  " }]): NativeTaskPrompt =>
  ({ input: { format: "amc-image-input@2", parts } });
const mixed = (parts: NativeTaskInputPart[] = [audio(), { type: "text", text: "" }, image(), { type: "text", text: "after α  " }]): NativeTaskPrompt =>
  ({ input: { format: "amc-audio-input@1", parts } });
const negotiated = { promptCapabilities: { image: true, audio: true }, _meta: { "dev.agentmaturity.amc": {
  orderedImageInput: "amc-image-input@2", audioInput: { format: "amc-audio-input@1", encoderId: "gemini-generate-content", encoderVersion: 2, mimeTypes: ["audio/wav"] }
} } };

describe("P10 exact original input admission", () => {
  test("legacy text retains its historical body hash, whitespace and optional-field omission", () => {
    const before = { clientRequestId: requestId, agentId: "default", provider: "stub", tools: "none", prompt: "  original\n " };
    const parsed = nativeTaskStartSchema.parse(before);
    expect(parsed).toEqual(before); expect(taskBodyHash(parsed)).toBe(taskBodyHash(before));
    expect(prepareNativeTaskInput(parsed, "stub")).toEqual({ kind: "text", text: before.prompt });
    expect(nativeTaskStartSchema.safeParse({ ...before, input: ordered().input }).success).toBe(false);
    expect(nativeTaskStartSchema.safeParse({ ...before, prompt: undefined }).success).toBe(false);
  });

  test("snapshot keeps empty/adjacent text and exact binary order despite caller mutation", () => {
    const parts: NativeTaskInputPart[] = [audio(), { type: "text", text: "" }, { type: "text", text: "  next\n" }, image(), audio()];
    const input = prepareNativeTaskInput(mixed(parts), "gemini-audio");
    expect(input.kind).toBe("audio");
    if (input.kind !== "audio") throw new Error("Missing audio snapshot");
    expect(input.parts.map(part => part.type)).toEqual(["audio", "text", "text", "image", "audio"]);
    expect(input.parts[1]).toEqual({ type: "text", text: "" });
    expect(input.parts[2]).toEqual({ type: "text", text: "  next\n" });
    const snapshot = JSON.stringify(input);
    parts.reverse(); parts.splice(0);
    expect(JSON.stringify(input)).toBe(snapshot); expect(Object.isFrozen(input.parts)).toBe(true);
    const first = input.parts[0];
    if (first?.type !== "audio") throw new Error("Missing first audio");
    expect(Buffer.from(first.audio.data, "base64")).toEqual(wavBytes());
    expect(first.audio.filename).toBe("acp-audio-1.wav");
  });

  test("dispatch calls only the matching SDK API and hands it original bytes", () => {
    const handle = {} as AMCNativeTurn;
    const session = { prompt: vi.fn<AMCNativeSession["prompt"]>(() => handle),
      promptParts: vi.fn<AMCNativeSession["promptParts"]>(() => handle),
      promptAudioParts: vi.fn<AMCNativeSession["promptAudioParts"]>(() => handle) };
    dispatchNativeTaskInput(session, prepareNativeTaskInput(ordered(), "openai"));
    expect(session.prompt).not.toHaveBeenCalled(); expect(session.promptAudioParts).not.toHaveBeenCalled();
    const imageParts = session.promptParts.mock.calls[0]![0];
    expect(imageParts.map(part => part.type)).toEqual(["image", "text", "text"]);
    if (imageParts[0]?.type !== "image") throw new Error("Missing original image");
    expect(imageParts[0].image.bytes).toEqual(Buffer.from(IMAGE_PNG_BASE64, "base64"));
    dispatchNativeTaskInput(session, prepareNativeTaskInput(mixed(), "gemini-audio"));
    expect(session.promptAudioParts).toHaveBeenCalledTimes(1); expect(session.promptParts).toHaveBeenCalledTimes(1);
    const audioParts = session.promptAudioParts.mock.calls[0]![0];
    if (audioParts[0]?.type !== "audio") throw new Error("Missing original audio");
    expect(audioParts[0].audio.bytes).toEqual(wavBytes());
    dispatchNativeTaskInput(session, prepareNativeTaskInput({ prompt: " unchanged " }, "stub"));
    expect(session.prompt).toHaveBeenCalledWith(" unchanged ");
  });

  test.each(["stub", "openai", "openai-responses", "anthropic", "gemini"] as NativeTaskProvider[])("%s cannot silently adopt the audio route", provider => {
    expect(() => prepareNativeTaskInput(mixed(), provider)).toThrow(/pinned provider/);
    expect(nativeTaskInputCapabilities(provider).audioMimeTypes).toEqual([]);
  });

  test("exact version negotiation is required, not just a provider name or capability boolean", () => {
    const imageInput = prepareNativeTaskInput(ordered(), "openai"), audioInput = prepareNativeTaskInput(mixed(), "gemini-audio");
    for (const input of [imageInput, audioInput]) {
      expect(() => assertNativeTaskInputCapability(negotiated, input)).not.toThrow();
      expect(() => assertNativeTaskInputCapability({ promptCapabilities: { image: true, audio: true } }, input)).toThrow(/negotiate/);
    }
    const wrongVersion = structuredClone(negotiated); wrongVersion._meta["dev.agentmaturity.amc"].audioInput.encoderVersion = 1;
    expect(() => assertNativeTaskInputCapability(wrongVersion, audioInput)).toThrow(/negotiate/);
    expect(() => assertNativeTaskInputCapability({ ...negotiated, promptCapabilities: { audio: true, image: false } }, audioInput)).toThrow(/negotiate/);
  });

  test("rejects URI, MIME, base64, header, version, field and sequence contradictions whole", () => {
    const original = audio();
    const invalid: unknown[] = [
      { input: { format: "amc-audio-input@1", parts: [{ ...original, uri: "https://unowned.invalid/a.wav" }] } },
      { input: { format: "amc-audio-input@1", parts: [{ ...original, filename: "original.wav" }] } },
      { input: { format: "amc-audio-input@1", parts: [{ ...original, mimeType: "audio/mpeg" }] } },
      { input: { format: "amc-audio-input@1", parts: [{ ...original, data: wavBytes().toString("base64") + "\n" }] } },
      { input: { format: "amc-audio-input@1", parts: [{ ...original, data: IMAGE_PNG_BASE64 }] } },
      { input: { format: "amc-audio-input@2", parts: [original] } },
      { input: { format: "amc-audio-input@1", parts: [image()] } },
      { input: { format: "amc-image-input@2", parts: [image(), original] } },
      mixed([original, { type: "text", text: "\ud800" }]), mixed([original, { type: "text", text: "\u0000" }]),
      mixed(Array.from({ length: 9 }, audio)), ordered(Array.from({ length: 21 }, image))
    ];
    expect(() => prepareNativeTaskInput(ordered(Array.from({ length: 20 }, image)), "gemini-audio")).not.toThrow();
    for (const value of invalid) expect(() => prepareNativeTaskInput(value as NativeTaskPrompt, "gemini-audio")).toThrow();
    expect(nativeTaskTurnSchema.safeParse({ clientRequestId: requestId, expectedRevision: 1, ...mixed(), command: "not-authority" }).success).toBe(false);
    expect(() => prepareNativeTaskInput(ordered([{ type: "image", mimeType: "image/gif", data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" }]), "gemini")).toThrow(/MIME/);
  });

  test("counts UTF-8 across text siblings and rejects ACP-size input before materializing media", () => {
    expect(() => prepareNativeTaskInput(mixed([audio(), { type: "text", text: "α".repeat(65_536) }, { type: "text", text: "α".repeat(65_537) }]), "gemini-audio"))
      .toThrow("This message has 257 KB of words. Up to 256 KB fit. Send the rest in a second message.");
    const large = { type: "audio" as const, mimeType: "audio/wav" as const, data: "A".repeat(Math.ceil(MAX_NATIVE_AUDIO_BYTES / 3) * 4) };
    expect(large.data.length).toBeLessThan(NATIVE_TASK_MAX_PARTS_BYTES);
    expect(() => prepareNativeTaskInput(mixed([{ ...large, data: large.data + "AAAA" }]), "gemini-audio")).toThrow(/Invalid ordered/);
    expect(nativeTaskInputCapabilities("gemini-audio")).toMatchObject({ maxTextBytes: 262_144, maxFileBytes: 5_242_880, maxAudioFileBytes: 4_194_304, maxPromptFrameBytes: 12_582_912,
      maxSerializedPartsBytes: 12_580_864, modelSupport: "not-probed" });
  });

  test("a message takes 256 KB of words, counted in bytes, and a chat that works on alone takes 16 KB", () => {
    const start = { clientRequestId: requestId, agentId: "default", provider: "stub", tools: "none" };
    for (const [prompt, fits] of [["a".repeat(CHAT_MAX_TEXT_BYTES), true], ["a".repeat(CHAT_MAX_TEXT_BYTES + 1), false],
      ["क".repeat(87_381), true], ["क".repeat(87_382), false]] as const) {
      expect([nativeTaskStartSchema.safeParse({ ...start, prompt }).success, nativeTaskTurnSchema.safeParse({ clientRequestId: requestId, expectedRevision: 1, prompt }).success]).toEqual([fits, fits]);
    }
    expect(prepareNativeTaskInput({ prompt: "a".repeat(200_000) }, "openai")).toEqual({ kind: "text", text: "a".repeat(200_000) });
    expect(() => prepareNativeTaskInput({ prompt: "a".repeat(340 * 1024) }, "openai")).toThrow("This message has 340 KB of words. Up to 256 KB fit. Send the rest in a second message.");
    const alone = nativeTaskStartSchema.safeParse({ ...start, detached: true, prompt: "a".repeat(16_385) });
    expect(wordsRefusal(alone.error!)).toMatchObject({ code: "NATIVE_INPUT_TOO_LARGE", statusCode: 413,
      message: "This message has 17 KB of words. Up to 16 KB fit when a chat goes on after you leave. Send the rest in a second message." });
    expect(nativeTaskStartSchema.safeParse({ ...start, detached: true, prompt: "a".repeat(16_384) }).success).toBe(true);
    expect(wordsRefusal(nativeTaskStartSchema.safeParse(start).error!)).toBeNull();
  });

  test("a request with a message has room for its pictures, every other request stays small", () => {
    const eleven = { text: "a".repeat(11 * 1024 * 1024) };
    expect(() => assertNativeTaskData(eleven)).toThrow(/bounded plain data/);
    expect(() => assertNativeTaskData(eleven, NATIVE_MESSAGE_BYTES)).not.toThrow();
    expect(() => assertNativeTaskData([eleven, eleven], NATIVE_MESSAGE_BYTES)).toThrow(/bounded plain data/);
  });

  test("no accessor, sparse array, hidden field or sanitized authority can enter the snapshot", () => {
    let reads = 0;
    const part = { type: "audio", mimeType: "audio/wav" };
    Object.defineProperty(part, "data", { enumerable: true, get() { reads++; return wavBytes().toString("base64"); } });
    expect(() => assertNativeTaskData({ input: { format: "amc-audio-input@1", parts: [part] } })).toThrow();
    expect(reads).toBe(0);
    const sparse = [audio(), audio()]; delete sparse[0];
    expect(() => assertNativeTaskData(sparse)).toThrow();
    const hidden = [audio()]; Object.defineProperty(hidden, Symbol("private"), { value: "not-authority" });
    expect(() => assertNativeTaskData(hidden)).toThrow();
    expect(() => assertNativeTaskData(JSON.parse('{"constructor":"not silently discarded"}'))).toThrow();
  });

  test("the signed retry identity includes original order, MIME, bytes and format", () => {
    const original = { clientRequestId: requestId, expectedRevision: 1, ...mixed() };
    const parsed = nativeTaskTurnSchema.parse(original);
    expect(taskBodyHash(parsed)).toBe(taskBodyHash(original));
    const changed = { clientRequestId: requestId, expectedRevision: 1, ...mixed([image(), audio()]) };
    expect(taskBodyHash(nativeTaskTurnSchema.parse(changed))).not.toBe(taskBodyHash(parsed));
    expect(taskBodyHash(nativeTaskTurnSchema.parse({ ...original, expectedRevision: 2 }))).not.toBe(taskBodyHash(parsed));
  });
});

test("the queue limit uses UTF-8 bytes and includes structured media", () => {
  const text = prepareNativeTaskInput({ prompt: "é" }, "stub");
  expect(() => assertQueuedInputWithinCap(text, 2)).not.toThrow();
  expect(() => assertQueuedInputWithinCap(text, 1)).toThrow(/2 bytes/);
  for (const input of [
    prepareNativeTaskInput({ input: { format: "amc-image-input@2", parts: [image()] } }, "openai"),
    prepareNativeTaskInput({ input: { format: "amc-audio-input@1", parts: [audio()] } }, "gemini-audio")
  ]) expect(() => assertQueuedInputWithinCap(input, 1)).toThrow(/Nothing was admitted/);
});

test("a manual message replaces later automatic marks without changing earlier ones", () => {
  const prior = { wentByItself: [1, 3, 5] } as NativeTaskDescriptor;
  expect(withByItself(prior, 3, false).wentByItself).toEqual([1]);
  expect(withByItself(prior, 2, true).wentByItself).toEqual([1, 2]);
  expect(withByItself(prior, 1, false).wentByItself).toBeUndefined();
  expect(withByItself(prior, null, false).wentByItself).toEqual([1, 3, 5]);
});

test("the automatic message audit identifies the submission without including chat contents", () => {
  const append = vi.spyOn(audit, "appendOpsAuditEvent").mockReturnValue({ eventId: "event", eventHash: "hash" });
  try {
    const task = { taskId: "task", sessionId: "s", agentId: "desk", name: "private" } as NativeTaskDescriptor;
    recordWentByItself("folder", task, 3, "request");
    expect(append).toHaveBeenCalledWith({
      workspace: "folder", auditType: "CHAT_MESSAGE_WENT_BY_ITSELF", subjectId: "s", agentId: "desk",
      payload: { chat: "task", message: 3, clientRequestId: "request", byItself: true }
    });
    recordWentByItself("folder", { ...task, sessionId: null }, null, "next");
    expect(append.mock.calls[1]?.[0]).not.toHaveProperty("subjectId");
  } finally { append.mockRestore(); }
});

test("picture and PDF limits count all decoded bytes together and give the size in the refusal", () => {
  const data = Buffer.alloc(4 * 1024 * 1024).toString("base64");
  const picture = { type: "image", mimeType: "image/png", data } as const;
  for (const [mimeType, label] of [["image/png", "pictures"], ["application/pdf", "files"]] as const) {
    const parsed = nativeTaskTurnSchema.safeParse({ clientRequestId: requestId, expectedRevision: 1,
      ...ordered([picture, { ...picture, mimeType }]) });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(wordsRefusal(parsed.error)).toMatchObject({
      message: expect.stringContaining(`These ${label} have 8 MB together. 7 MB fit`)
    });
  }
});

test("a PDF must match the chosen AI and cannot share a message with sound", () => {
  const pdf = { type: "image", mimeType: "application/pdf", data: IMAGE_PNG_BASE64 } as const;
  expect(() => prepareNativeTaskInput(ordered([pdf]), "openai")).toThrow(/gets no PDF/);
  expect(() => prepareNativeTaskInput(mixed([pdf, audio()]), "gemini-audio")).toThrow(/PDF and a sound/);
  expect(() => prepareNativeTaskInput(ordered([pdf]), "anthropic")).toThrow(/not a PDF/);
});

test("the on-device AI refuses reserved signs without changing the person's words for other AIs", () => {
  const prompt = "Explain the symbol <|";
  expect(() => prepareNativeTaskInput({ prompt }, "ondevice")).toThrow(/small AI cannot read/);
  expect(prepareNativeTaskInput({ prompt }, "stub")).toEqual({ kind: "text", text: prompt });
});

test("a detached task takes one signed set of checks and no interactive choices", () => {
  const base = { clientRequestId: requestId, agentId: "default", provider: "stub", prompt: "Review my notes." };
  const folder = { ...base, tools: "workspace", toolsDigest: "a".repeat(64) };
  const validation = { configSha256: "b".repeat(64), checkIds: ["review"] };
  const detached = { ...folder, detached: true, acceptanceChecks: validation };
  expect(nativeTaskStartSchema.parse(detached)).toEqual({ ...folder, detached: true, validation });
  const schema = nativeTaskStartSchema;
  expect(() => schema.parse({ ...detached, validation })).toThrow(/one signed set/);
  expect(() => schema.parse({ ...detached, toolNames: ["fs_read"] })).toThrow(/interactive workspace/);
  expect(() => schema.parse({ ...detached, smallChanges: true })).toThrow(/Small changes/);
  expect(() => schema.parse({ ...detached, fast: true })).toThrow(/faster way/);
  expect(() => schema.parse({ ...detached, prompt: undefined, ...ordered() })).toThrow(/require text/);
  expect(() => schema.parse({ ...base, tools: "web", fast: true })).toThrow(/faster way/);
  expect(() => schema.parse({ ...base, tools: "none", validation })).toThrow(/signed workspace tools/);
});
