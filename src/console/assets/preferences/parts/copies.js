// Copies of the workspace, and the space its records take up.
import { apiGet, apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { time } from "../../self/facts.js";
import { close, command } from "../../self/parts.js";
import { backup, canMeasure, space } from "../facts.js";
import { note } from "./note.js";

const PATH = "/api/v1/keeping/copies";
const VERIFY = "amc backup verify copy.amcbackup";
const TRUST = "An unknown signing key can leave an unchanged copy marked untrusted. Use --pubkey with a key you trust.";
const isOwner = (me) => me.roles?.includes("OWNER") === true;

const lastCopy = (data, me) => !canMeasure(me) ? "An owner or operator can check the last copy." : data === undefined ? "Looking for a copy…" : backup(data?.last);

const form = html`<form class="s-form" data-act="copies-make" autocomplete="off">
  <label for="copy-word">Password for this copy</label>
  <input id="copy-word" name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" aria-describedby="copy-word-why">
  <label for="copy-again">The same password again</label>
  <input id="copy-again" name="again" type="password" autocomplete="new-password" required minlength="10" maxlength="1024">
  <p id="copy-word-why">At least 10 letters or numbers. AMC does not keep it. Without it nobody can open the copy, not even you.</p>
  <div class="actions"><button type="submit" class="btn go">Make the copy</button>${close("Cancel")}</div></form>`;

async function make(_, field, api) {
  const [first, again] = ["password", "again"].map((name) => field.elements.namedItem(name));
  if (first.value !== again.value) { again.setCustomValidity("The two passwords are not the same."); again.reportValidity(); again.oninput = () => again.setCustomValidity(""); return; }
  const password = first.value;
  field.reset();
  api.shut();
  note(api, "copies", { made: "AMC makes a copy and reads it back. This can take a while." });
  try {
    const { made, ...list } = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { password } });
    const last = await apiGet("/ops/backup/status").catch(() => null);
    note(api, "copies", { ...list, last, made: `The copy is ready. AMC read all ${made.files.toLocaleString("en-GB")} files in it back. It is ${made.file} in the folder “AMC copies” in your home folder. Put a second one on another computer.` });
  } catch (error) {
    note(api, "copies", { made: "" });
    throw error;
  }
}

const MOST = 8;
/** The newest copies in the folder. Older ones stay there, and AMC deletes none of them. */
const listed = ({ copies: all }) => html`${table(["Made", "Size", "Name", "What you can do"], all.slice(0, MOST).map(({ file, madeTs, bytes }) => [
  time(madeTs), `${(bytes / 1_000_000).toLocaleString("en-GB", { maximumFractionDigits: 1 })} MB`, html`<code>${file}</code>`,
  html`${btn("Try it", { act: "copies-trying", val: file })} ${btn("Get it back", { act: "copies-back", val: file, quiet: true })}`]))}
  ${all.length > MOST && html`<p class="s-hidden">${all.length - MOST} older ${all.length - MOST === 1 ? "copy is" : "copies are"} in the folder.</p>`}`;

const passwordOf = (file) => html`<form class="s-form" data-act="copies-try" data-val="${file}" autocomplete="off">
  <label for="copy-old">Password of this copy</label>
  <input id="copy-old" name="password" type="password" autocomplete="off" required maxlength="1024">
  <div class="actions"><button type="submit" class="btn go">Try it</button>${close("Cancel")}</div></form>`;

async function attempt(file, field, api) {
  const word = field.elements.namedItem("password"), password = word.value;
  word.value = "";
  const { files, madeTs, current } = await apiNativeRequest(`${PATH}/try`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { file, password } });
  api.shut();
  note(api, "copies", { made: `The copy of ${time(madeTs)} is whole. AMC opened it and compared all ${files.toLocaleString("en-GB")} files.${
    current ? "" : " It is older than the rules or holds that count now, so AMC gives its files back for reading only."}` });
}

export const copies = {
  id: "copies", group: "records",
  load: async (me) => {
    const [last, list] = await Promise.all([canMeasure(me) ? apiGet("/ops/backup/status") : undefined, isOwner(me) ? apiNativeRequest(PATH) : undefined]);
    return { last, ...list };
  },
  lines: (data, { me }) => [
    { title: "Copies", text: `${lastCopy(data, me)} Keep one on another computer.`, result: data?.made,
      control: isOwner(me) ? btn("Make a copy", { act: "copies-ask", icon: "save" }) : btn("How to make a copy", { act: "copies-how" }), find: "backup restore save move export" },
    ...(canMeasure(me) ? [{ title: "Space for records", text: "This reads the stored files and can take a while.", result: data?.space, control: btn("Measure space", { act: "copies-measure" }), find: "disk size storage megabytes full" }] : [])
  ],
  more: (data) => html`${data?.copies?.length > 0 && listed(data)}${cmd("amc backup create --workspace . --out copy.amcbackup", "Makes a locked copy at any place. AMC_BACKUP_PASSPHRASE_FILE names the file with its password.")}
    ${cmd(VERIFY, "Checks that copy with the same password.")}${cmd("amc maintenance stats", "How much space AMC uses.")}`,
  acts: {
    "copies-ask": (_, __, api) => api.ask("Make a copy", "The copy holds everything in this workspace: records, chats, rules and the locked keys. To read the chats in it on another computer, you also need the passphrase of this workspace. The copy goes into the folder “AMC copies” in your home folder.", form),
    "copies-make": make,
    "copies-trying": (file, _, api) => api.ask("Try this copy", `AMC opens ${file} and compares every file in it. It changes nothing.`, passwordOf(file)),
    "copies-try": attempt,
    "copies-back": (file, _, api) => api.ask("Get the files back", "In a terminal, in a folder where AMC works. AMC asks for the password of the copy and puts the files into a new folder, to read them. The words of the chats also need the passphrase of the workspace that was copied. Nothing here changes.",
      html`${command(`amc backup open ${file}`, "The copy lies on this computer.")}${command("amc backup open path/to/copy.amcbackup", "Another place or another computer.")}${close()}`),
    "copies-how": (_, __, api) => api.ask("Make a copy", "Only the owner can make one here. In a terminal, on the computer where AMC runs, it works with a password from a private file.",
      html`${command("export AMC_BACKUP_PASSPHRASE_FILE=password.txt", "Replace password.txt with the path to that file.")}
        ${command("amc backup create --workspace . --out copy.amcbackup", "Run in the workspace. This makes a locked copy.")}${command(VERIFY, TRUST)}${close()}`),
    async "copies-measure"(_, __, api) {
      api.say("Measuring space…");
      note(api, "copies", { space: space(await apiGet("/ops/maintenance/stats").catch(() => null)) });
    }
  }
};
