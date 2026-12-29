import { afterEach, expect, test, vi } from "vitest";
import { copies } from "../../src/console/assets/preferences/parts/copies.js";

const path = "/api/v1/keeping/copies";
const card = { file: "clinic-abc123-2026-12-29-150455.amcbackup", madeTs: Date.UTC(2026, 11, 29), bytes: 1000000, planned: false };
const list = { copies: [card], plan: null, folder: "AMC copies" };
const record = "AMC kept the folder unchanged. The signed copy itself is the record.";

afterEach(() => { vi.unstubAllGlobals(); });

function settings(reply: object, role = "OWNER") {
  const me = { roles: [role], nativeCsrfToken: "visit" };
  const state = { data: { copies: {} as Record<string, unknown> } };
  const api = { state, me, ask: vi.fn(), shut: vi.fn(), toast: vi.fn(), say: vi.fn(),
    draw: (change: typeof state) => Object.assign(state, change) };
  const calls: string[] = [];
  const first: { value: string } = { value: crypto.randomUUID() };
  const again = { value: first.value, setCustomValidity: vi.fn(), reportValidity: vi.fn(), oninput: () => {} };
  const field = { elements: { namedItem: (name: string) => name === "password" ? first : again },
    reset: () => { first.value = again.value = ""; } };
  const secret = first.value;
  vi.stubGlobal("window", { location: { pathname: "/console/settings" } });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    if (url === "/ops/backup/status") return Response.json({ lastBackupTs: null });
    if (url === "/ops/maintenance/stats") return Response.json({ dbSizeBytes: 4, blobs: { bytes: 3 }, archive: { bytes: 2 }, logsBytes: 1 });
    if (init.method === "POST") {
      expect(new Headers(init.headers).get("x-amc-native-csrf")).toBe(me.nativeCsrfToken);
      if (!url.endsWith("/end")) expect(JSON.parse(String(init.body)).password === secret).toBe(true);
    }
    return reply instanceof Response ? reply : Response.json({ ok: true, data: reply });
  });
  return { api, field, first, again, calls, lines: () => copies.lines(state.data.copies, api) };
}

test.each([true, false])("Settings tells the owner what records a copy made before an update (%s)", async beforeUpdate => {
  const made = { ...card, files: 1250, summary: "The copy is whole.", ...(beforeUpdate && { beforeUpdate: true }) };
  const { api, calls, field, first, again, lines } = settings({ ...list, made });
  copies.acts["copies-ask"](null, null, api);
  expect(String(api.ask.mock.calls[0]![2])).toContain('data-act="copies-make"');
  const making = copies.acts["copies-make"](null, field, api);
  expect(lines()[0]).toMatchObject({ result: expect.stringContaining("AMC makes a copy and reads it back.") });
  expect(String(lines()[0]?.control)).toContain('aria-busy="true" disabled');
  expect(api.say).toHaveBeenCalledWith(expect.stringContaining("AMC makes a copy"));
  expect(first.value.length + again.value.length).toBe(0);
  await making;
  expect(String(lines()[0]?.control)).not.toContain("disabled");
  expect(calls).toEqual([`POST ${path}`, "GET /ops/backup/status"]);
  const result = String(api.state.data.copies.made);
  expect(String(lines()[0]?.result)).toBe(result);
  expect(result).toContain(made.summary);
  expect(result).not.toContain("missing");
  expect(result).toContain("AMC read all 1,250 files in it back.");
  expect(result).toContain(`<bdi data-named>${card.file}</bdi>`);
  expect(result.includes(record)).toBe(beforeUpdate);
  expect(result.match(/The signed copy itself is the record\./g) ?? []).toHaveLength(beforeUpdate ? 1 : 0);
  expect(String(copies.more(api.state.data.copies))).toContain(`data-act="copies-trying" data-val="${card.file}"`);
});

test.each(["This folder was missing 1 file named in the records (see amc verify).", "The signed copy rules leave out 2 files named in the records.",
  "1 file named in the records is damaged (see amc verify). The copy holds it as it is.",
  "AMC copied what is here. The records do not check out (see amc verify)."])
("Settings gives the same result for a new, planned and reopened copy (%s)", async summary => {
  const made = { ...card, files: 81, summary };
  const plan = { every: "day", keep: 7, nextTs: Date.now(), last: { ts: made.madeTs, summary }, failed: null };
  const { api, field, lines } = settings({ ...list, made, plan });
  await copies.acts["copies-make"](null, field, api);
  expect(api.say).toHaveBeenLastCalledWith(summary);
  const check = settings({ ...made, current: true });
  await copies.acts["copies-try"](card.file, check.field, check.api);
  for (const line of [String(lines()[0]?.result), lines()[1]?.text, check.lines()[0]?.result]) {
    expect(line).toContain(summary);
    expect(line).not.toContain("whole");
  }
});

test("Settings checks both entries locally and clears the progress message on a refused copy", async () => {
  const { api, calls, field, again, lines } = settings(Response.json({ code: "COPY_BUSY", error: "Try again." }, { status: 409 }));
  again.value = crypto.randomUUID();
  await copies.acts["copies-make"](null, field, api);
  expect(calls).toEqual([]);
  expect(again.reportValidity).toHaveBeenCalledOnce();
  again.oninput();
  expect(again.setCustomValidity).toHaveBeenLastCalledWith("");
  again.value = field.elements.namedItem("password").value;
  await expect(copies.acts["copies-make"](null, field, api)).rejects.toMatchObject({ code: "COPY_BUSY" });
  expect(lines()[0]).toMatchObject({ result: "" });
  expect(String(lines()[0]?.control)).not.toContain("disabled");
  expect(calls).toEqual([`POST ${path}`]);
});

test("the plan reports the new copy alongside any trouble keeping the older ones", async () => {
  const summary = "The signed copy rules leave out 2 files named in the records.";
  const why = "AMC could not tidy up the older copies.";
  const plan = { every: "day", keep: 3, nextTs: Date.now(), last: { ts: card.madeTs, summary }, failed: { ts: Date.now(), why } };
  const { api } = settings({ ...list, plan });
  const text = copies.lines(await copies.load(api.me), api)[1]?.text;
  expect(text).toContain(summary);
  expect(text).toContain(why);
  expect(text).not.toContain("did not work");
});

test.each([true, false])("trying a copy explains whether its rules are current (%s)", async current => {
  const { api, calls, field, first } = settings({ ...card, files: 17, current });
  copies.acts["copies-trying"](card.file, null, api);
  expect(String(api.ask.mock.calls[0]![2])).toContain('data-act="copies-try"');
  await copies.acts["copies-try"](card.file, field, api);
  expect(first.value.length).toBe(0);
  expect(calls).toEqual([`POST ${path}/try`]);
  expect(String(api.state.data.copies.made).includes("for reading only")).toBe(!current);
  copies.acts["copies-back"](card.file, null, api);
  expect(String(api.ask.mock.calls[1]![2])).toContain(`amc backup open ${card.file}`);
});

test("only an owner sees the list of copies and the locked schedule", async () => {
  const { api, calls } = settings({ ...list, plan: "locked" });
  const data = await copies.load(api.me);
  expect(calls.sort()).toEqual([`GET ${path}`, "GET /ops/backup/status"]);
  expect(copies.lines(data, api)[1]?.text).toContain("AMC is locked");
  await copies.acts["copies-measure"](null, null, api);
  expect(api.state.data.copies.space).toContain("10 bytes");
  const viewer = settings(list, "VIEWER");
  const rows = copies.lines(await copies.load(viewer.api.me), viewer.api);
  expect(viewer.calls).toEqual([]);
  expect(rows).toHaveLength(1);
  expect(String(rows[0]?.control)).toContain('data-act="copies-how"');
  copies.acts["copies-how"](null, null, viewer.api);
  expect(String(viewer.api.ask.mock.calls[0]![2])).toContain("amc backup create");
});

test("an owner can set a weekly schedule and end it without making another copy", async () => {
  const plan = { every: "week", keep: 3, nextTs: Date.now(), failed: null };
  const { api, field, calls, lines } = settings({ ...list, plan });
  vi.stubGlobal("FormData", class extends FormData {
    constructor() { super(); this.set("every", "week"); this.set("keep", "3"); }
  });
  copies.acts["copies-plan-ask"](null, null, api);
  expect(String(api.ask.mock.calls[0]![2])).toContain('data-act="copies-plan"');
  const recovery = "If records are missing or damaged, AMC also keeps the most complete of the earlier copies.";
  expect(api.ask.mock.calls[0]![1]).toContain(recovery);
  await copies.acts["copies-plan"](null, field, api);
  expect(lines()[1]?.text).toContain("Every week while AMC runs. It keeps the newest 3");
  expect(lines()[1]?.text).toContain(recovery);
  copies.acts["copies-plan-ask"](null, null, api);
  expect(String(api.ask.mock.calls[1]![2])).toContain('data-act="copies-plan-end"');
  await copies.acts["copies-plan-end"](null, null, api);
  expect(calls).toEqual([`POST ${path}/plan`, `POST ${path}/plan/end`]);
  expect(api.toast).toHaveBeenLastCalledWith("AMC makes no more copies by itself. The ones that are there stay.");
});
