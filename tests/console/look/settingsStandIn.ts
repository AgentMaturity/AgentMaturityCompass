import type { IncomingMessage, ServerResponse } from "node:http";
import { chatChoices, recordedChoices, type ChatAi, type Choices } from "../../../src/settings/chatSettings.js";
import { settingAt } from "../../../src/settings/register.js";
import { settingsFrom, SettingsError } from "../../../src/settings/settingsStore.js";
import { valueSchema, type SettingValue } from "../../../src/settings/settingTypes.js";
import { settingsView, type SettingsView, type SettingView } from "../../../src/settings/settingsView.js";

/** One setting as the page gets it. A test can make up a row that AMC does not have yet. */
export type Row = Omit<SettingView, "id"> & { readonly id: string };
type Values = Record<string, SettingValue>;

/**
 * AMC's settings with the answers of src/api/settingsRouter.ts: the real words and the real rules, and no file.
 * It refuses what the real one refuses: a change without its two headers, an unknown setting, a value that does not fit,
 * and a setting that the organisation decides.
 */
export class SettingsStandIn {
  /** What the person changed. null: never anything, so the choices of the browser stay. */
  values: Values | null = null;
  /** What the organisation set for this computer. */
  fixed: Values = {};
  /** Rows that only a test has. */
  more: readonly Row[] = [];
  /** What is wrong with the file of the person. */
  problem: string | null = null;
  /** The answer to the next change, in place of a saved one. */
  refusal: { status: number; code: string; error: string } | null = null;
  /** Every change the page asked for, in order. */
  readonly asked: { method: string; values?: Record<string, SettingValue | null> }[] = [];

  constructor(patch: Partial<SettingsStandIn> = {}) {
    Object.assign(this, patch);
  }

  /** As the answer to "who is signed in" brings them: only what is not the default, and null before the first change. */
  forPages(): Values | null {
    const rows = this.view(true).settings.filter(({ page, from }) => page && from !== "default");
    return this.values || rows.length > 0 ? Object.fromEntries(rows.map(({ id, value }) => [id, value!])) : null;
  }

  view(account: boolean): Omit<SettingsView, "settings"> & { readonly settings: readonly Row[] } {
    const all = settingsView(null), own = account && !this.problem ? this.values ?? {} : {};
    const settings = [...all.settings, ...this.more].map((row): Row =>
      row.id in this.fixed ? { ...row, value: this.fixed[row.id]!, from: "organisation" }
        : row.id in own ? { ...row, value: own[row.id]!, from: "you" } : { ...row, value: row.control.default, from: "default" });
    return { ...all, settings, keeps: account && !this.problem, problem: account ? this.problem : null };
  }

  /** What the signed record of a chat holds. `before`: the choices of the chat that it goes on from. */
  recorded(ai: ChatAi, asked: Choices | undefined, before?: Choices): Choices {
    return recordedChoices(chatChoices(ai, settingsFrom(before ?? this.values ?? {}, this.fixed), asked));
  }

  #change(values: Record<string, SettingValue | null>): void {
    const rows = this.view(true).settings, next = { ...this.values };
    for (const [id, value] of Object.entries(values)) {
      const row = rows.find((one) => one.id === id);
      if (!row) throw new SettingsError("SETTING_UNKNOWN", 404, `AMC has no setting ${id}.`);
      if (value !== null && !valueSchema(row.control).safeParse(value).success) throw new SettingsError("VALUE_REFUSED", 400, `AMC cannot use this value for "${row.title}".`);
      if (row.from === "organisation") throw new SettingsError("SET_BY_ORGANISATION", 403, `Your organisation set "${row.title}" for this computer.`);
      if (value === null || JSON.stringify(value) === JSON.stringify(row.control.default)) delete next[id];
      else next[id] = value;
    }
    this.values = next;
  }

  async answer(request: IncomingMessage, response: ServerResponse, path: string, url: URL, account: boolean): Promise<void> {
    const give = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body)); };
    const method = request.method ?? "GET";
    let text = "";
    if (method !== "GET") for await (const part of request) text += String(part);
    try {
      if (path === "/api/v1/settings/chat" && method === "GET") {
        const { provider = "", model = null, tools = "" } = Object.fromEntries(url.searchParams) as Record<string, string | undefined>;
        const rows = chatChoices({ provider, model, tools }, settingsFrom(account ? this.values ?? {} : {}, this.fixed));
        return give(200, { ok: true, data: { settings: rows.map((row) => ({ ...settingAt(row.id), ...row })) } });
      }
      if (path !== "/api/v1/settings" || !["GET", "PATCH", "DELETE"].includes(method)) throw new SettingsError("NOT_FOUND", 404, "AMC does not know this address.");
      if (method !== "GET") {
        const body = JSON.parse(text) as { values?: Record<string, SettingValue | null>; confirmed?: boolean };
        this.asked.push({ method, ...(body.values && { values: body.values }) });
        if (request.headers["x-amc-native-intent"] !== "task-workspace-v1" || request.headers["x-amc-native-csrf"] !== "stand-in") throw new SettingsError("NATIVE_CSRF_REQUIRED", 403, "Refresh the page.");
        if (!account) throw new SettingsError("NO_PERSON", 403, "Without an account AMC keeps no settings here. This browser can keep them.");
        if (this.refusal) {
          const { status, code, error } = this.refusal;
          this.refusal = null;
          return give(status, { ok: false, error, code });
        }
        if (method === "PATCH") this.#change(body.values ?? {});
        else if (body.confirmed === true) { this.values = {}; this.problem = null; }
        else throw new SettingsError("INPUT_INVALID", 400, "AMC did not understand this request. Nothing changed. Open the page again.");
      }
      return give(200, { ok: true, data: this.view(account) });
    } catch (error) {
      if (!(error instanceof SettingsError)) throw error;
      return give(error.statusCode, { ok: false, error: error.message, code: error.code });
    }
  }
}
