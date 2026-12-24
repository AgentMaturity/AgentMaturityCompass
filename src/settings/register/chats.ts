import type { Setting } from "../settingTypes.js";

/** How the list of chats looks (src/console/assets/chat/list.js). */
export const CHATS_SETTINGS = {
  "list.order": {
    group: "chat", title: "Order of your chats", help: "How AMC sorts the list of your chats. Pinned chats stand at the top in every order.",
    find: "sort group list pin branches", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { days: "By day", name: "By name", ai: "By AI", copies: "Copies below their chat" }, default: "days" }
  }
} as const satisfies Record<string, Setting>;
