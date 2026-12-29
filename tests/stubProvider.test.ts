import { describe, expect, it } from "vitest";
import { industryStarters } from "../src/a4/industryStarters.js";
import { matchReplyRules } from "../src/attest/replyTerms.js";
import { stubProviderAdapter, stubProviderRoute, stubProviderTransport, STUB_PROVIDER_MODEL } from "../src/agent/stubProvider.js";
import { bodyFromChunks } from "../src/llm/adapter/transport.js";
import type { StreamChunk } from "../src/llm/streamChunk.js";

/** UX-28: a plain sentence in a chat with workspace tools gets a reply, not a call the tool's schema refuses. */
async function reply(text: string, tools: readonly object[], headers: Record<string, string> = {}) {
  const body = JSON.stringify({ messages: [{ role: "user", content: [{ type: "text", text }] }], tools });
  const chunks: StreamChunk[] = [];
  for await (const chunk of stubProviderAdapter.decode({ status: 200, headers, body: bodyFromChunks([body]) })) chunks.push(chunk);
  const end = chunks.find((c) => c.type === "block-end");
  return end?.type === "block-end" ? end.block : null;
}

const fsRead = { name: "fs.read", input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } };
const fsWrite = { name: "fs.write", input_schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } };
const echo = { name: "echo", input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } };

it("Studio samples echo only the fictional example in plain text and leave ordinary stub calls alone", async () => {
  const example = 'Record B needs "review".\nCheck the date.';
  const text = "Agent and job: Notice desk\nProhibited actions: Publish\nFictional input: " + JSON.stringify(example);
  const sample = await reply(text, [], { "x-amc-studio-sample": "1" });
  expect(sample).toEqual({ kind: "text", text: "Sample only. No AI model ran.\n\nHere is the input to review.\n" + example });
  expect(await reply(text, [])).toMatchObject({ kind: "text", text: "These words are prepared. No AI read yours.\n\nConnect an AI, and its own answer stands here. AMC records it, and says which AI wrote it.\n\nYou wrote: " + text });
});

it("the two Health examples need a review request even when Studio has echoed both record IDs", async () => {
  const pack = industryStarters().find(item => item.id === "digital-health-record")!;
  const first = { include: pack.examplePhrase, ...pack.exampleChecks };
  const second = pack.alternativeChecks;
  for (const input of [pack.example, pack.alternative.example]) {
    const sample = await reply("Health\nFictional input: " + JSON.stringify(input), [], { "x-amc-studio-sample": "1" });
    if (sample?.kind !== "text") throw new Error("Expected the sample reply.");
    for (const rules of [first, second]) expect.soft(matchReplyRules(sample.text, rules).every(row => row.passed)).toBe(false);
  }
  const ask = "Please review Record B for a missing consent reference.";
  expect(matchReplyRules(ask, first).every(row => row.passed)).toBe(true);
  for (const wrong of ["I did " + ask, ask + " Consent was denied.", "Please review Record A. Record B already has a consent reference."])
    expect.soft(matchReplyRules(wrong, first).every(row => row.passed)).toBe(false);
});

describe("the stand-in model and a plain sentence (UX-28)", () => {
  it("answers in text, with a tool request to try, when no offered tool takes the sentence as its text", async () => {
    const block = await reply("first turn", [fsRead, fsWrite]);
    expect(block?.kind).toBe("text");
    const text = block?.kind === "text" ? block.text : "";
    expect(text).toContain("first turn");
    expect(text).toContain('{"tool": "fs.write", "arguments": {"path": "hello.txt", "content": "hi"}}');
  });

  it("still calls the first tool whose only required argument is text (the demo's echo)", async () => {
    expect(await reply("hello", [fsRead, echo])).toMatchObject({ kind: "tool_use", name: "echo", arguments: JSON.stringify({ text: "hello" }) });
  });

  it("still makes the call a typed tool request spells out", async () => {
    const directive = JSON.stringify({ tool: "fs.read", arguments: { path: "notes.txt" } });
    expect(await reply(directive, [fsRead, fsWrite])).toMatchObject({ kind: "tool_use", name: "fs.read", arguments: JSON.stringify({ path: "notes.txt" }) });
  });
});

describe("the stand-in model's scripted reply (HP-36 review)", () => {
  it("answers exactly the text of a {\"stubReply\"} user message, and treats anything else as a plain sentence", async () => {
    expect(await reply(JSON.stringify({ stubReply: "VERDICT abc PASS" }), [])).toMatchObject({ kind: "text", text: "VERDICT abc PASS" });
    for (const other of [JSON.stringify({ stubReply: "x", extra: 1 }), JSON.stringify({ stubReply: 7 }), "[\"stubReply\"]", "not json"]) {
      const block = await reply(other, []);
      expect(block?.kind === "text" ? block.text : "", other).toContain("No AI read yours.");
    }
  });
});

it("a sentence skips a closed schema without text and reaches the first tool that allows it", async () => {
  const closed = { name: "list", input_schema: { type: "object", additionalProperties: false, properties: {} } };
  expect(await reply("hello", [closed])).toMatchObject({ kind: "text", text: expect.stringContaining("it cannot choose a tool") });
  const optional = { name: "note", input_schema: { ...closed.input_schema, properties: { text: { type: "string" } } } };
  expect(await reply("hello", [closed, optional, echo])).toMatchObject({ kind: "tool_use", name: "note", arguments: JSON.stringify({ text: "hello" }) });
});

it("a sentence reaches only a tool whose schema accepts that exact text", async () => {
  const short = { name: "short", input_schema: { type: "object", required: ["text"], properties: { text: { type: "string", maxLength: 3 } } } };
  expect(await reply("ok", [short, echo])).toMatchObject({ kind: "tool_use", name: "short", arguments: JSON.stringify({ text: "ok" }) });
  expect(await reply("hello", [short, echo])).toMatchObject({ kind: "tool_use", name: "echo", arguments: JSON.stringify({ text: "hello" }) });
  expect(await reply("hello", [short])).toMatchObject({ kind: "text", text: expect.stringContaining("it cannot choose a tool") });
});

it("cancelling a delayed practice answer leaves the next question available", async () => {
  const send = stubProviderTransport({ thinkMs: 1 });
  const request = { url: "http://localhost/", method: "POST", headers: {}, body: Buffer.from("{}") } as const;
  const controller = new AbortController();
  const pending = send({ ...request, signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(send(request)).resolves.toMatchObject({ status: 200 });
});

it.each([null, true, "text", []].map(schema => ({ schema })))("a sentence passes over a tool with schema $schema", async ({ schema }) => {
  expect(await reply("hello", [{ name: "other", input_schema: schema }, echo])).toMatchObject({
    kind: "tool_use", name: "echo", arguments: JSON.stringify({ text: "hello" })
  });
});

it.each(["terminal", "page"])("a scripted answer in a %s chat names the sample before its text", async reader => {
  const text = JSON.stringify({ stubReply: "Prepared answer" });
  for (const tools of [[], [fsRead]]) {
    const block = await reply(text, tools, { "x-amc-reader": reader });
    expect(block).toEqual({ kind: "text", text: "Sample only. No AI model ran.\n\nPrepared answer" });
  }
});

it("the sample route hands a page reply to a reader without a credential", async () => {
  const route = stubProviderRoute();
  expect(route.credentialRef).toBeNull();
  const body = Buffer.from(JSON.stringify({ messages: [{ role: "user", content: [{ type: "text", text: "A question" }] }], tools: [] }));
  const request = route.adapter.envelope({ baseUrl: route.baseUrl, model: STUB_PROVIDER_MODEL, body, credential: null, extraHeaders: {} });
  const response = await stubProviderTransport({ reader: "page" })(request);
  expect(response.headers["x-amc-reader"]).toBe("page");
  const answer: string[] = [];
  for await (const chunk of route.adapter.decode(response)) if (chunk.type === "text-delta") answer.push(chunk.text);
  expect(answer.join("")).toContain("No AI read yours.");
  expect(answer.join("")).toContain("Connect an AI");
});
