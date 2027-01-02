/** A short chain and an agent with one local arithmetic tool. Requires Node 22.23.1 or newer. */
import { ChatOpenAI } from "@langchain/openai";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import { StringOutputParser } from "@langchain/core/output_parsers";
import { createAgent, tool } from "langchain";
import { z } from "zod";
import { settings, showReply } from "../frameworks/gateway.mjs";

const integer = z.number().int().min(-1_000_000).max(1_000_000);
const multiply = tool(({ left, right }) => String(left * right), {
  name: "multiply",
  description: "Multiply two small integers.",
  schema: z.object({ left: integer, right: integer }).strict()
});

const { model, client } = settings();
const llm = new ChatOpenAI({
  model, apiKey: client.apiKey, configuration: client,
  maxRetries: 0, streaming: false, useResponsesApi: false
});
const prompt = ChatPromptTemplate.fromMessages([
  ["system", "Give a short answer."],
  ["human", "{question}"]
]);
const chain = prompt.pipe(llm).pipe(new StringOutputParser());
console.log(await chain.invoke({ question: "What is 42 times 17?" }));
const agent = createAgent({ model: llm, tools: [multiply] });
const result = await agent.invoke({
  messages: [{ role: "user", content: "Use the calculator for 123 times 456." }]
}, { recursionLimit: 5 });
showReply(result.messages.at(-1)?.content);
