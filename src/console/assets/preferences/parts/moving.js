// The person's settings in a file, and back (src/settings/transfer.ts). The server reads the file and changes nothing. What
// it found stands in a table with a tick on each line, and only the person's press makes it count.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { plainErrorText } from "../../plainError.js";
import { planOf, showPlan } from "../several.js";

const FILE = "/api/v1/settings/file";
const send = (api, path, body) => apiNativeRequest(path, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });

function save(name, text) {
  const href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  Object.assign(document.createElement("a"), { download: name, href }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** The window of the computer for choosing a file. AMC gets the words of the file and never its path. */
function choose(api, accept, use) {
  const field = Object.assign(document.createElement("input"), { type: "file", accept });
  field.addEventListener("change", () => {
    const [file] = field.files;
    if (file) use(file).catch((error) => api.toast(plainErrorText(error), { stay: true }));
  });
  field.click();
}

const aboutMe = (lines) => lines.length > 0 && html`<h3 class="s-also">About you</h3>${lines.map(({ text }, at) => html`<label class="s-tick"><input type="checkbox" name="line" value="${at}"><span>${text}</span></label>`)}`;

async function readFile(api, file) {
  if (file.size > 512 * 1024) return api.toast("This file is too large for a file with settings.", { stay: true });
  const { title, values, lines, left } = await send(api, FILE, { text: await file.text() });
  const taken = (form) => {
    const picked = [...form.querySelectorAll("[name=line]:checked")].map((box) => lines[Number(box.value)]);
    return picked.length > 0 && (async () => {
      await send(api, "/api/v1/about-you/lines", { lines: picked, from: "brought" });
      api.toast(picked.length === 1 ? "One line is in About you now." : `${picked.length} lines are in About you now.`);
    });
  };
  // A setting that costs something or sends words to a company starts without its tick.
  showPlan(api, { title, about: "This is what would change here. Take out the tick where you want to keep what you have.", rows: planOf(api, values), off: (one) => Boolean(one.careful),
    left: left.map(({ what, why }) => [what, why]), also: aboutMe(lines), then: taken, done: `${title} are here now.` });
}

export const moving = {
  id: "moving", group: "sets",
  lines: (_, s) => s.view.keeps ? [
    { title: "Save my settings as a file", text: "For another computer, or to keep. The file holds no key and no password.", find: "export download backup take along move sync json", control: btn("Save the file", { act: "moving-save" }) },
    { title: "Bring settings from a file", text: "From AMC, Claude Code, Codex or pi. You see every change before it counts.", find: "claude codex pi move switch import upload restore load json", control: btn("Choose the file", { act: "moving-choose" }) }
  ] : [],
  more: (_, s) => s.view.keeps && html`<details class="s-left"><summary>Where the other programs keep their settings</summary>
    ${table(["Program", "File in your home folder"], [["Claude Code", ".claude/settings.json"], ["Codex", ".codex/config.toml"], ["pi", ".pi/agent/settings.json"]])}
    <p>A name that begins with a dot is hidden. On a Mac, press ⌘⇧. in the window for choosing a file to see it.</p>
    <p>Skills, helpers, tool programs and texts have a page of their own: <a href="./bring">Bring your things</a>. Keys, sign-ins and rules that allow something never come along.</p></details>`,
  acts: {
    "moving-save": (_, __, api) => api.ask("Save my settings as a file", "The file holds what you changed on this page, also words that you wrote here. It holds no key, no password and no rule of the workspace. Your name for commits and the words that an AI does not see come along only with About you.",
      html`${btn("Save the file", { act: "moving-save-yes", val: "", go: true })}${btn("Save it with About you", { act: "moving-save-yes", val: "yes" })}`),
    async "moving-save-yes"(also, _, api) {
      const { text } = await apiNativeRequest(`${FILE}${also && "?aboutMe=yes"}`);
      api.shut();
      save("amc-settings.json", text);
      api.toast("“amc-settings.json” lies with your downloads.");
    },
    "moving-choose": (_, __, api) => choose(api, ".json,.toml,application/json", (file) => readFile(api, file))
  }
};
