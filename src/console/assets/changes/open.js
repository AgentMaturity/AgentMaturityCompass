// "Open in VS Code" or "Show in folder" beside a file, as the person chose under Settings, "Files open in" (src/toolhub/openInEditor.ts).
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { rowsOf } from "./lines.js";
import { wordsOf } from "./putBack.js";

const NAMES = { code: "VS Code", cursor: "Cursor", zed: "Zed", sublime: "Sublime Text", xcode: "Xcode", jetbrains: "JetBrains" };

/** The first line that is new, or the first one that is still there. */
export function firstLine(text) {
  const rows = text ? rowsOf(text) : [];
  return (rows.find(({ kind }) => kind === "new") ?? rows.find(({ now }) => now !== null))?.now ?? 1;
}

/** The buttons for one file. `opens`: the setting; without a choice the folder opens. */
export const openButtons = (path, line, opens) => html`${btn(html`${Object.hasOwn(NAMES, opens ?? "") ? `Open in ${NAMES[opens]}` : "Show in folder"}<span class="sr"> ${path}</span>`, { act: "h-open", val: `${line}:${path}` })}
  <span class="pro">${btn(html`Copy the path<span class="sr"> ${path}</span>`, { act: "amc-copy", val: path })}</span>`;

export function openActs({ chat, agent }) {
  return {
    "h-open": async (place, _, api) => {
      const at = place.indexOf(":"), line = Number(place.slice(0, at)), path = place.slice(at + 1);
      try {
        const { opensIn } = await apiNativeRequest("/api/v1/changes/open", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(20_000),
          body: { chat, ...(agent !== "default" && { agentId: agent }), path, line } });
        api.toast(Object.hasOwn(NAMES, opensIn) ? `${NAMES[opensIn]} opens the file.` : "The folder opens on your computer.");
      } catch (error) {
        if (error.status === 401) throw error;
        api.toast(wordsOf(error), { stay: true });
      }
    }
  };
}
