import { field, keepDraft, write } from "./bar.js";
import { writing } from "./live.js";
import { act } from "./server.js";
import { turnsOf } from "./turns.js";

const UNREAD = "The answer was complete before the AI read your words. They stand in the field for your next message.";

/**
 * The answer ended. Words that went out with "Send it now" and that the AI never read are not used any more, so they go back
 * into the field. `steered`: what this page sent into this answer, { text, read }. What the AI read stands in the record.
 */
export function unreadBack({ open, steered = [] }, { task, events }) {
  if (steered.every(({ read }) => read)) return { steered: [] };
  const turns = turnsOf(events, task), read = turns.length - 1 - turns.findLastIndex(({ during }) => !during);
  const left = steered.filter((one) => !one.read).slice(Math.max(0, read - steered.filter((one) => one.read).length));
  if (!left.length) return { steered: [], notice: "" };
  const typed = [...left.map(({ text }) => text), field()?.value].filter(Boolean).join("\n\n");
  write(typed);
  keepDraft(open, typed);
  return { steered: [], typed, notice: UNREAD };
}

// A pending receipt already belongs to the running turn. Sending those words again could do the work twice.
export async function steer(api) {
  const { chat, steering, stale, files, open, sent, readOnly } = api.state, task = chat?.task;
  if (steering || stale || readOnly || !task || task.queue || task.trial || sent && !sent.there) return;
  const text = field().value;
  if (!text.trim()) return;
  const long = new TextEncoder().encode(text).length > 16384;
  if (task.state !== "running" || files.length || long)
    return api.draw({ notice: `${long ? "These words are too long to send while the AI works. Up to 16 KB fit." : files.length ? "A file cannot go to the AI while it works." : "The AI does not take words at this moment."} They wait in the field. Send them when this answer ends.` });
  api.draw({ steering: true, notice: "Sending your words to the working AI…" });
  const here = () => api.state.open === open && api.state.chat?.task.revision === task.revision;
  try {
    const result = await act(task, "steer", { text });
    if (!here()) return;
    const accepted = ["pending", "consumed"].includes(result.status), read = result.status === "consumed";
    if (accepted) api.set({ steered: [...api.state.steered ?? [], { text, read }] });
    if (accepted && field()?.value === text) {
      write("");
      keepDraft(open, "");
      api.set({ typed: "" });
    }
    const notice = result.status === "consumed" ? "The AI took your words into this answer."
      : result.status === "pending" ? "Sent. The AI has not read your words yet."
      : "The AI did not take your words. They wait in the field for your next message.";
    const { chat: now } = api.state;
    // The answer can have ended while AMC waited for the AI to read the words.
    api.draw({ notice: [notice, result.reason].filter(Boolean).join(" "), steering: false, ...(!writing(now.task) && !read && accepted && unreadBack(api.state, now)) });
  } catch (error) {
    if (!here()) return;
    const refused = error.status >= 400 && error.status < 500;
    api.draw({ steering: false, notice: refused ? `${error.message} Your words wait in the field for your next message.`
      : "AMC could not confirm delivery. Check the answer before sending these words again." });
  }
}
