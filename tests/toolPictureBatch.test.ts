import { expect, test } from "vitest";
import { ToolPictures } from "../src/agent/toolPictures.js";
import type { LoopInbox } from "../src/agent/inbox.js";
import type { LoopRoute } from "../src/agent/stepRunner.js";
import type { SessionService } from "../src/session/sessionService.js";
import { pictureOf, picturesIn } from "../src/tools/builtin/toolPicture.js";

const bytes = Buffer.from("ffd8ffd9", "hex");
const block = { type: "image", data: bytes.toString("base64") };

test("a tool result can include unknown blocks beside its pictures", () => {
  expect(picturesIn("read", [null, block, { type: "unknown" }])).toEqual([{ name: "read 1", bytes }]);
});

test("parallel tools share twenty pictures for the next step", () => {
  const nextStep: { origin: string; parts?: readonly unknown[] }[] = [];
  const inbox = { nextStep, insert(_: string, _text: string, origin: string, options: { parts?: readonly unknown[] }) {
    nextStep.push({ origin, parts: options.parts });
  } } as unknown as LoopInbox;
  const route = { providerId: "openai", pinned: { encoderId: "openai-responses", encoderVersion: 4,
    capabilities: { protocol: "openai-responses", features: { "image-input": "supported" } } } } as LoopRoute;
  const receiver = new ToolPictures({} as SessionService, inbox, route);
  for (const tool of ["camera", "reader"]) {
    for (const picture of picturesIn(tool, Array.from({ length: 12 }, () => block))) receiver.accept(picture);
  }
  expect(nextStep.filter(message => message.parts)).toHaveLength(20);
  expect(nextStep.every(message => message.origin === "tool")).toBe(true);
  nextStep.length = 0;
  receiver.accept({ name: "new.jpg", bytes });
  expect(nextStep[0]?.parts).toHaveLength(2);
});

test("a five MiB picture is included and a larger one stays unread", () => {
  const limit = 5 * 1024 * 1024, image = Buffer.alloc(limit);
  image.set(bytes.subarray(0, 2));
  image.set(bytes.subarray(2), limit - 2);
  expect(pictureOf("photo.jpg", limit, () => image).pictures?.[0]?.bytes === image).toBe(true);
  expect(pictureOf("large.jpg", limit + 1, () => { throw new Error("unexpected read"); }).pictures).toBeUndefined();
});
