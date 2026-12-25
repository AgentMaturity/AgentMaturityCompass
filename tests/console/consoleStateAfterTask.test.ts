/**
 * After a console task, Live runs counts it the way Agent sessions lists it: the counters read the same sessions route as
 * the list below them, so the two cannot disagree. Runtime runs are still counted beside the sessions.
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, test } from "vitest";
import { pageIntroHtml, runCardsHtml, statRowHtml } from "../../src/console/assets/dailyView.js";
import { liveRunCounts, liveRunEmptyHtml, liveRunNoteHtml, sessionsCountPath } from "../../src/console/assets/liveRunCounts.js";
import { emptyState, moreInfo } from "../../src/console/assets/pageKit.js";

const app = readFileSync("src/console/assets/app.js", "utf8");
const bodyOf = (source: string, signature: string): string => {
  const start = source.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
};
const escape = (text: unknown) => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const ZERO = { running: 0, degraded: 0, completed: 0, total: 0, latest: null };
const session = (id: string, extra: Record<string, unknown> = {}) => ({ sessionId: id, agentId: "default", sealed: false, turns: 1, actions: [], moreActions: 0, ...extra });

/** Live runs as the page draws it, with the runtime routes and the sessions route answering as given. */
async function liveRuns(status: unknown, sessions: unknown | Error, runs: unknown[] = []): Promise<{ html: string; paths: string[] }> {
  const root = { innerHTML: "" };
  const paths: string[] = [];
  const context = vm.createContext({
    root, currentAgent: () => "default",
    apiGet: async (path: string) => {
      paths.push(path);
      if (path.startsWith("/api/v1/runtime/status")) return { ok: true, data: status };
      if (path.startsWith("/api/v1/runtime/runs")) return { ok: true, data: { runs } };
      if (path.startsWith("/api/v1/evidence/sessions")) {
        if (sessions instanceof Error) throw sessions;
        return { ok: true, data: sessions };
      }
      return null;
    },
    apiPost: async () => ({}), errText: (error: Error) => error.message, pageIntroHtml, statRowHtml, runCardsHtml, emptyState, moreInfo,
    liveRunCounts, liveRunEmptyHtml, liveRunNoteHtml, sessionsCountPath,
    renderRuntimeEventRows: () => "", renderRuntimeRunRows: () => "", renderAgentSessionsInto: () => {}, toolRatesHtml: () => "",
    plainCodeHtml: (value: unknown) => escape(value), showResult: () => {}, formatTime: () => "", htmlEscape: escape,
    document: { getElementById: () => null }, onAction: () => {}
  });
  vm.runInContext([bodyOf(app, "function apiPayload(envelope)"), bodyOf(app, "async function renderRuntimeRuns()")].join("\n"), context);
  await (context.renderRuntimeRuns as () => Promise<void>)();
  return { html: root.innerHTML, paths };
}
const figure = (html: string, label: string) => html.match(new RegExp(`<strong>([^<]*)</strong><span>${label}</span>`))?.[1] ?? null;

describe("Live runs counts agent sessions", () => {
  test("one open console task and no runtime run: one in all, one open, and no 'No live runs yet.'", async () => {
    const { html, paths } = await liveRuns(ZERO, { sessions: [session("task-session-1")], total: 1, nextCursor: null });
    expect(figure(html, "in all")).toBe("1");
    expect(figure(html, "open")).toBe("1");
    expect(figure(html, "running")).toBe("0");
    expect(html).not.toContain("No live runs yet.");
    expect(html).toContain("agent sessions from the console and the terminal");
    expect(paths).toContain("/api/v1/evidence/sessions?agentId=default&limit=50");
  });

  test("a sealed session counts as finished", async () => {
    const { html } = await liveRuns(ZERO, { sessions: [session("closed-1", { sealed: true })], total: 1, nextCursor: null });
    expect(figure(html, "finished")).toBe("1");
    expect(figure(html, "open")).toBe("0");
    expect(figure(html, "in all")).toBe("1");
  });

  test("runtime runs are still counted beside the sessions", async () => {
    const { html } = await liveRuns({ running: 1, degraded: 1, completed: 2, total: 4, latest: null }, { sessions: [], total: 0, nextCursor: null });
    expect([figure(html, "running"), figure(html, "need a look"), figure(html, "finished"), figure(html, "in all")]).toEqual(["1", "1", "2", "4"]);
  });

  test("an unreadable session has its own figure, and a split over the newest page says so", async () => {
    const sessions = [session("broken-1", { agentId: null, unreadable: { code: "MISSING", reason: "record is incomplete" } }),
      session("open-1"), session("closed-1", { sealed: true })];
    const { html } = await liveRuns({ running: 0, degraded: 0, completed: 1, total: 1, latest: null }, { sessions, total: 70, nextCursor: "3" });
    expect(figure(html, "in all")).toBe("71");
    expect(figure(html, "open, of the newest 3")).toBe("1");
    expect(figure(html, "finished, of the newest 3")).toBe("2");
    expect(figure(html, "could not be read, of the newest 3")).toBe("1");
  });

  test("a refused sessions read is said in words and shows no session figure", async () => {
    const refusal = new Error("No session is listed: this workspace's evidence did not pass its checks (TAMPERED). Run amc verify in this workspace for the detail.");
    const { html } = await liveRuns(ZERO, refusal);
    expect(html).toContain("Agent sessions could not be counted");
    expect(html).toContain("did not pass its checks (TAMPERED)");
    expect(figure(html, "open")).toBeNull();
    expect(figure(html, "in all")).toBe("0");
    expect(html).toContain("count only runs recorded by connected agents");
    expect(html, "a refused read must not claim that nothing exists").not.toContain("No live runs yet.");
    expect(html).toContain("No run recorded by a connected agent yet.");
  });

  test("the card under the counters says which of the three cases holds", () => {
    const withSession = liveRunEmptyHtml(liveRunCounts(ZERO, { sessions: [session("s-1")], total: 1, nextCursor: null }), "default");
    expect(withSession).toBe("<p>No run recorded by a connected agent yet. The agent sessions below are counted above.</p>");
    expect(liveRunEmptyHtml(liveRunCounts(ZERO, { error: "refused" }), "default")).toBe("<p>No run recorded by a connected agent yet.</p>");
    const empty = liveRunEmptyHtml(liveRunCounts(ZERO, { sessions: [], total: 0, nextCursor: null }), "it's");
    expect(empty).toContain("No live runs yet.");
    expect(empty).toContain("<code>amc connect --agent=&#39;it&#39;\\&#39;&#39;s&#39;</code>");
  });

  test("the fallback refusal is a sentence of its own", () => {
    expect(liveRunNoteHtml(liveRunCounts(ZERO, {}))).toContain("could not be read. The figures count only");
  });
});
