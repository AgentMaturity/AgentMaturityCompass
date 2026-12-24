/** /api/v1/chats in Studio's API description. src/api/chatsRouter.ts answers it and docs/CHATS.md explains it. */
import { full, integer, object, only, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const away = { ...integer, minimum: 0, description: "The number of messages when the person put the chat away. A new message brings it back." };
const marks = { type: "object", additionalProperties: object({ away }), description: "By the number of the chat. A chat without a mark is not here." };
const nobody = { "403": { description: "Nobody signed in at this computer." } };

export function chatsOperations(): Paths {
  return protectedEndpoints("Chats", [
    { method: "GET", path: "/chats/marks", summary: "Read how the signed-in person sorted their chats", sessionOnly: true, query: { agentId: text },
      data: full({ marks, closed: { ...integer, description: "How many of the person's chats with this agent are closed for good." },
        problem: { type: ["string", "null"], description: "Why AMC cannot use the marks." } }), responses: nobody },
    { method: "POST", path: "/chats/marks", summary: "Put chats away or bring them back", sessionOnly: true, nativeIntent: true, data: full({ marks }),
      description: "Changes up to 200 chats together. null takes a mark off. The chats themselves do not change, and nothing is signed.",
      body: only({ chats: { type: "object", minProperties: 1, maxProperties: 200, additionalProperties: object({ away: { type: ["integer", "null"], minimum: 0 } }) } }),
      responses: { ...nobody, "400": { description: "AMC did not understand the change. Nothing changed." },
        "409": { description: "AMC cannot change the file, or it holds 2,000 marks." }, "503": { description: "Another window is changing the marks. Try again." } } }
  ]);
}
