import type { Setting } from "../settingTypes.js";

/** How the list of chats looks (src/console/assets/chat/list.js). */
export const CHATS_SETTINGS = {
  "chat.private": {
    group: "chat", title: "Private chat", help: "The words of the chat go when you end it. AMC keeps a signed line that it took place.",
    chat: true, once: true, takesEffect: "chat", control: { kind: "switch", default: false }
  },
  "list.order": {
    group: "chat", title: "Order of your chats", help: "How AMC sorts the list of your chats. Pinned chats stand at the top in every order.",
    find: "sort group list pin branches", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { days: "By day", name: "By name", ai: "By AI", copies: "Copies below their chat", project: "By project" }, default: "days" }
  },
  "list.hidden": {
    group: "chat", title: "Hide the list of your chats", help: "The chat has the window for itself. The button Chats above it brings the list back.",
    find: "sidebar column panel collapse", pro: true, page: true, takesEffect: "now", control: { kind: "switch", default: false }
  },
  "list.width": {
    group: "chat", title: "Width of the list", help: "How much room the list of your chats takes beside the chat.",
    find: "sidebar column size", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { narrow: "Narrow", normal: "Normal", wide: "Wide" }, default: "normal" }
  },
  "list.put-away-after": {
    group: "privacy", title: "Put old chats away", help: "A chat without a new message for so long leaves the list on the page and stands under Put away. AMC deletes nothing and closes nothing.",
    find: "archive clean up history old chats days", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", "30": "After 30 days", "90": "After 90 days", "365": "After a year" }, default: "never" }
  },
  "list.words-go-after": {
    group: "privacy", title: "Words of closed chats go", help: "AMC deletes the words of a chat this long after you closed it for good. A signed line says that the chat took place. Only for an account of this AMC.",
    careful: "Nobody can bring those words back.",
    asks: "AMC then deletes the words of every chat this long after you closed it for good, and does not ask again. Chats that you closed before count too, so words can go within the next hour. Nobody can bring them back.",
    find: "delete history automatically retention days old chats", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", "7": "After 7 days", "30": "After 30 days", "90": "After 90 days" }, default: "never" }
  }
} as const satisfies Record<string, Setting>;
