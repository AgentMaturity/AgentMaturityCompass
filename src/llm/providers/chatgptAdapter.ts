import { z } from "zod";
import { planFailure } from "../aiFailures.js";
import { LlmError } from "../llmFailure.js";
import { CHATGPT_CHAT_CAPABILITIES } from "../adapter/providerCapabilities.js";
import type { LlmAdapter } from "../adapter/adapterTypes.js";
import { decodeResponses, openaiResponsesAdapter } from "./openaiResponsesAdapter.js";

const image = z.strictObject({ type: z.literal("input_image"), detail: z.literal("auto"),
  image_url: z.string().regex(/^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/) });
const user = z.strictObject({ role: z.literal("user"), content: z.union([z.string(), z.array(z.union([image,
  z.strictObject({ type: z.literal("input_text"), text: z.string() })])).min(1)]) });
const assistant = z.strictObject({ role: z.literal("assistant"), content: z.string(), phase: z.enum(["commentary", "final_answer"]).optional() });
const wire = z.strictObject({ model: z.string().min(1), instructions: z.string().min(1), store: z.literal(false), stream: z.literal(true),
  input: z.array(z.union([user, assistant])).min(1) });

export const chatgptAdapter: LlmAdapter = {
  id: "chatgpt", version: 1, encoderId: openaiResponsesAdapter.encoderId, encoderVersion: 5,
  capabilities: CHATGPT_CHAT_CAPABILITIES,
  envelope(input) {
    const refuse = (): never => { throw new LlmError("Use your ChatGPT plan for a chat without tools.", "INVALID_REQUEST"); };
    if (input.baseUrl !== "https://api.openai.com" || Object.keys(input.extraHeaders).length) return refuse();
    // Admission asks for the endpoint alone. It supplies neither a body nor a credential.
    if (input.body.length || input.credential !== null) {
      let data: z.infer<typeof wire>;
      try { data = wire.parse(JSON.parse(input.body.toString("utf8"))); } catch { return refuse(); }
      if (!input.credential || data.model !== input.model || data.input.at(-1)?.role !== "user") return refuse();
    }
    return openaiResponsesAdapter.envelope(input);
  },
  decode: response => decodeResponses(response, true),
  describeFailure({ status, bodyText }) {
    let code: unknown;
    try {
      const parsed = JSON.parse(bodyText);
      code = parsed?.error?.code ?? parsed?.code ?? parsed?.error;
    } catch { /* Only the status survives a non-JSON error. */ }
    return planFailure(status, code);
  }
};
