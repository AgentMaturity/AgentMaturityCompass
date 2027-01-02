// The page Old chats: chats of other programs that this person brought over (src/studio/oldChats.ts).
import { start } from "./look/frame.js";
import { load, mount, oldChatsActs } from "./oldChats/actions.js";
import { oldChatsView } from "./oldChats/view.js";

void start({ page: "old-chats", title: "Old chats", place: "chat", load, mount, render: oldChatsView, acts: oldChatsActs });
