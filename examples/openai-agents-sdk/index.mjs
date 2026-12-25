import { Agent, OpenAIChatCompletionsModel, run, setTracingDisabled } from "@openai/agents";
import OpenAI from "openai";
import { settings, showReply } from "../frameworks/gateway.mjs";

setTracingDisabled(true);
const { model, client } = settings();
const desk = new Agent({
  name: "Equipment desk",
  instructions: "Identify missing dates in this fictional register. Never invent a date.",
  model: new OpenAIChatCompletionsModel(new OpenAI(client), model)
});
const result = await run(desk, "Box A has a date. Box B has none. Which needs review?", { maxTurns: 1 });
showReply(result.finalOutput);
