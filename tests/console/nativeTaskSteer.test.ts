// The steer control on the Run a task page (HP-07): shown only while a turn runs, its answer in words, the text kept
// when it was not sent, and every answer written as text.
import { describe, expect, test, vi } from "vitest";
import { bindNativeTaskSteer } from "../../src/console/assets/nativeTaskSteer.js";

type Node = { hidden: boolean; disabled: boolean; value: string; className: string; textContent: string; focus(): void };
const node = (): Node => ({ hidden: false, disabled: false, value: "", className: "", textContent: "", focus: vi.fn() });

function mount(post: (path: string, body: unknown) => Promise<unknown>, task: Record<string, unknown> | null = { taskId: "t1", state: "running", revision: 3 }) {
  const nodes: Record<string, Node> = { nativeTaskSteerForm: node(), nativeTaskSteerText: node(), nativeTaskSteerOut: node(), nativeTaskSteer: node() };
  let submit!: (event: { preventDefault(): void }) => Promise<void>;
  const toggle = bindNativeTaskSteer({ el: (id: string) => nodes[id], getTask: () => task, post,
    endpoint: (id: string, suffix: string) => `/api/v1/native-tasks/${id}${suffix}?agentId=default`,
    listen: (_target: unknown, _type: string, fn: typeof submit) => { submit = fn; } });
  const send = async (text: string) => { nodes.nativeTaskSteerText!.value = text; await submit({ preventDefault() {} }); return nodes; };
  return { nodes, toggle, send };
}

describe("steer control", () => {
  test("shows only while the turn runs, and greys out while the view is out of date", () => {
    const { nodes, toggle } = mount(vi.fn());
    toggle({ state: "running" }, false);
    expect([nodes.nativeTaskSteerForm!.hidden, nodes.nativeTaskSteer!.disabled]).toEqual([false, false]);
    toggle({ state: "running" }, true);
    expect(nodes.nativeTaskSteer!.disabled).toBe(true);
    toggle({ state: "idle" }, false);
    expect(nodes.nativeTaskSteerForm!.hidden).toBe(true);
    toggle(null, false);
    expect(nodes.nativeTaskSteerForm!.hidden).toBe(true);
  });

  test("taken in: says so with the turn and clears the box; the text goes as typed, markup included", async () => {
    const hostile = "steer <img src=x onerror=alert(7)></script> ‮abc‬";
    const post = vi.fn(async () => ({ status: "consumed", turn: 2, requestEventId: "r" }));
    const nodes = await mount(post).send(hostile);
    expect(post).toHaveBeenCalledExactlyOnceWith("/api/v1/native-tasks/t1/steer?agentId=default", { expectedRevision: 3, text: hostile });
    expect(nodes.nativeTaskSteerOut!.textContent).toBe("The agent took it in at its next safe point. (turn 2)");
    expect(nodes.nativeTaskSteerOut!.className).toBe("status-ok");
    expect(nodes.nativeTaskSteerText!.value).toBe("");
    expect(nodes.nativeTaskSteer!.disabled).toBe(false);
  });

  test("not read yet: says it was sent and when the agent reads it, and clears the box so it is not sent twice", async () => {
    const reason = "The agent has not read it yet. It reads it at its next safe point.";
    const nodes = await mount(async () => ({ status: "pending", turn: null, reason })).send("Use staging.");
    expect(nodes.nativeTaskSteerOut!.textContent).toBe(`Sent. ${reason}`);
    expect(nodes.nativeTaskSteerOut!.className).toBe("muted");
    expect(nodes.nativeTaskSteerText!.value).toBe("");
  });

  test("refused: shows the reason as text and keeps the box", async () => {
    const nodes = await mount(async () => ({ status: "refused", turn: 1, reason: "This turn has reached its limit of four steering submissions." })).send("Fifth.");
    expect(nodes.nativeTaskSteerOut!.textContent).toBe("Refused: This turn has reached its limit of four steering submissions.");
    expect(nodes.nativeTaskSteerOut!.className).toBe("status-bad");
    expect(nodes.nativeTaskSteerText!.value).toBe("Fifth.");
  });

  test("a 4xx is a refusal with Studio's words; anything else leaves the outcome unknown", async () => {
    const refused = await mount(async () => { throw Object.assign(new Error("The task revision changed. Refresh before submitting."), { status: 409 }); }).send("x");
    expect(refused.nativeTaskSteerOut!.textContent).toBe("Not sent: The task revision changed. Refresh before submitting. The running turn goes on as before.");
    const lost = await mount(async () => { throw Object.assign(new Error("Internal server error"), { status: 500 }); }).send("x");
    expect(lost.nativeTaskSteerOut!.textContent).toBe("No answer arrived, so this page cannot tell whether the agent took it in. Refresh status to see the turn.");
  });

  test("empty text or a turn that is not running sends nothing", async () => {
    const post = vi.fn();
    const empty = await mount(post).send("   ");
    expect(empty.nativeTaskSteerOut!.textContent).toBe("Write the steering text, at most 16 KiB. Nothing was sent.");
    await mount(post, { taskId: "t1", state: "idle", revision: 3 }).send("late");
    expect(post).not.toHaveBeenCalled();
  });
});
