import { field, keepDraft, write } from "./bar.js";
import { act } from "./server.js";

// A pending receipt already belongs to the running turn. Sending those words again could do the work twice.
export async function steer(api) {
  const { chat, steering, stale, files, open, sent, readOnly } = api.state, task = chat?.task;
  if (steering || stale || readOnly || !task || task.queue || task.trial || sent && !sent.there) return;
  const text = field().value;
  if (!text.trim()) return;
  if (task.state !== "running" || files.length || new TextEncoder().encode(text).length > 16384)
    return api.draw({ notice: "Your words wait in the field for the next message. Send them when this answer ends." });
  api.draw({ steering: true, notice: "Sending your words to the working AI…" });
  const here = () => api.state.open === open && api.state.chat?.task.revision === task.revision;
  try {
    const result = await act(task, "steer", { text });
    if (!here()) return;
    const accepted = ["pending", "consumed"].includes(result.status);
    if (accepted && field()?.value === text) {
      write("");
      keepDraft(open, "");
      api.set({ typed: "" });
    }
    const notice = result.status === "consumed" ? "The AI took your words into this answer."
      : result.status === "pending" ? "Sent. The AI has not read your words yet."
      : "The AI did not take your words. They wait in the field for your next message.";
    api.draw({ notice: [notice, result.reason].filter(Boolean).join(" "), steering: false });
  } catch (error) {
    if (!here()) return;
    const refused = error.status >= 400 && error.status < 500;
    api.draw({ steering: false, notice: refused ? `${error.message} Your words wait in the field for your next message.`
      : "AMC could not confirm delivery. Check the answer before sending these words again." });
  }
}
