import { expect, test } from "vitest";
import { helperLimits } from "../../src/settings/chat/helpers.js";

test("a helper's explicit level stays distinct from the chat default", () => {
  const chat = { "chat.helpers": true, "chat.effort": "high" };
  expect(helperLimits({ ...chat, "chat.helpers.effort": "low" })?.effort).toBe("low");
  expect(helperLimits({ ...chat, "chat.helpers.effort": "chat" })).not.toHaveProperty("effort");
});
