// Steering the running turn from the console (HP-07): text sent to the existing steer route, which the agent reads at its
// next safe point through the signed inbox. The answer is the disposition (taken in, not taken in, refused, or sent and
// not read yet while the agent is on a tool call or an approval wait), not a new task view, so it never marks the page's
// view as stale. At most four per turn and 16 KiB each, as the runtime allows.
const MAX_STEER_BYTES = 16 * 1024;
const WORDS = { consumed: "The agent took it in at its next safe point.", "not-consumed": "The turn ended before the agent read it", refused: "Refused" };

/**
 * Binds the steer form of the task page. `getTask` returns the current task view; `post(path, body)` is the page's own
 * native request; `endpoint(taskId, suffix)` its path builder; `listen` ties the listener to the page's lifetime.
 */
export function bindNativeTaskSteer({ el, listen, getTask, post, endpoint }) {
  const form = el("nativeTaskSteerForm"), input = el("nativeTaskSteerText"), out = el("nativeTaskSteerOut"), button = el("nativeTaskSteer");
  let sending = false;
  listen(form, "submit", async (event) => {
    event.preventDefault();
    const task = getTask();
    const text = input.value;
    if (!task || task.state !== "running" || sending) return;
    if (!text.trim() || new TextEncoder().encode(text).length > MAX_STEER_BYTES) { out.className = "status-bad"; out.textContent = "Write the steering text, at most 16 KiB. Nothing was sent."; input.focus(); return; }
    sending = true; button.disabled = true;
    out.className = "muted"; out.textContent = "Sending…";
    try {
      const result = await post(endpoint(task.taskId, "/steer"), { expectedRevision: task.revision, text });
      const status = result?.status, reason = typeof result?.reason === "string" ? result.reason : "";
      out.className = status === "consumed" ? "status-ok" : status === "pending" ? "muted" : "status-bad";
      out.textContent = status === "consumed" ? `${WORDS.consumed}${Number.isInteger(result.turn) ? ` (turn ${result.turn})` : ""}`
        : status === "pending" ? `Sent. ${reason}` : `${WORDS[status] ?? "Not taken in"}${reason ? `: ${reason}` : "."}`;
      // Sent text leaves the box, so it is not sent twice; a refused one stays to be changed.
      if (status === "consumed" || status === "pending") input.value = "";
    } catch (error) {
      out.className = "status-bad";
      // A 4xx means Studio answered and refused; anything else (a timeout, a lost answer) leaves the outcome unknown.
      out.textContent = error?.status >= 400 && error?.status < 500 ? `Not sent: ${String(error.message).replace(/\.$/, "")}. The running turn goes on as before.`
        : "No answer arrived, so this page cannot tell whether the agent took it in. Refresh status to see the turn.";
    } finally { sending = false; button.disabled = false; }
  });
  /** Shown only while a turn runs; `blocked` greys the button while the page's view is out of date. */
  return (task, blocked) => {
    form.hidden = !task || task.state !== "running";
    button.disabled = sending || blocked;
  };
}
