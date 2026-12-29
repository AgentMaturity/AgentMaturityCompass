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
const isOwner = (me) => me.roles?.includes("OWNER") === true;

const lastCopy = (data, me) => !canMeasure(me) ? "An owner or operator can check the last copy." : data === undefined ? "Looking for a copy…" : backup(data?.last);

const twice = (label) => html`<label for="copy-word">${label}</label>
  <input id="copy-word" name="password" type="password" autocomplete="new-password" required minlength="10" maxlength="1024" aria-describedby="copy-word-why">
  <label for="copy-again">The same password again</label>
  <input id="copy-again" name="again" type="password" autocomplete="new-password" required minlength="10" maxlength="1024">`;
const form = html`<form class="s-form" data-act="copies-make" autocomplete="off">${twice("Password for this copy")}
  <p id="copy-word-why">At least 10 letters or numbers. AMC does not keep it. Without it nobody can open the copy, not even you.</p>
  <div class="actions"><button type="submit" class="btn go">Make the copy</button>${close("Cancel")}</div></form>`;

/** The password, or null after the form said that the two are different. */
function passwordIn(field) {
  const [first, again] = ["password", "again"].map((name) => field.elements.namedItem(name));
  if (first.value === again.value) return first.value;
  again.setCustomValidity("The two passwords are not the same.");
  again.reportValidity();
  again.oninput = () => again.setCustomValidity("");
  return null;
}

async function make(_, field, api) {
  const password = passwordIn(field);
  if (password === null) return;
  field.reset();
  api.shut();
  const progress = "AMC makes a copy and reads it back. You can keep working.";
  note(api, "copies", { making: true, made: progress });
  api.say(progress);
  try {
    const { made, ...list } = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { password } });
    const last = await apiGet("/ops/backup/status").catch(() => null);
    const summary = made.summary ?? "The copy is ready.";
    note(api, "copies", { ...list, last, making: false, made: html`${summary} AMC read all ${made.files.toLocaleString("en-GB")} files in it back. It is <bdi data-named>${made.file}</bdi> in the folder “AMC copies” in your home folder. Put a second one on another computer.${made.beforeUpdate ? " AMC kept the folder unchanged. The signed copy itself is the record." : ""}` });
    api.say(summary);
  } catch (error) {
    note(api, "copies", { making: false, made: "" });
    throw error;
  }
}

const EVERY = { day: "Every day", week: "Every week" };
const RECOVERY = "If files go missing, AMC also keeps the newest copy with the fewest missing files for recovery.";
function planned({ plan }) {
  if (plan === "locked") return "AMC is locked, so it makes no copy by itself.";
  if (!plan) return "Off. While AMC runs, it can make a copy every day or every week and read it back.";
  const kept = `${EVERY[plan.every]} while AMC runs. It keeps the newest ${plan.keep} of these copies. ${RECOVERY}`;
  const last = plan.last ? `AMC made the last copy on ${time(plan.last.ts)}. ${plan.last.summary} ` : "";
  if (plan.failed) return `${last || `The last try on ${time(plan.failed.ts)} did not work. `}${plan.failed.why}`;
  return `${last}${kept} The next one is due ${plan.nextTs <= Date.now() + 600_000 ? "within ten minutes" : `on ${time(plan.nextTs)}`}.`;
}
const planForm = (plan) => html`<form class="s-form" data-act="copies-plan" autocomplete="off">
  <label for="copy-every">How often</label>
  <select id="copy-every" name="every">${Object.entries(EVERY).map(([value, name]) => html`<option value="${value}"${plan?.every === value && html` selected`}>${name}</option>`)}</select>
  <label for="copy-keep">How many to keep</label>
  <input id="copy-keep" name="keep" type="number" min="2" max="60" required value="${plan?.keep ?? 7}">
  ${twice("Password for these copies")}
  <p id="copy-word-why">At least 10 letters or numbers. AMC keeps it in the key store of this workspace. Keep it yourself as well: when this computer is gone, only you have it.</p>
  <div class="actions"><button type="submit" class="btn go">Start these copies</button>${plan && btn("Stop these copies", { act: "copies-plan-end" })}${close("Cancel")}</div></form>`;
async function plan(_, field, api) {
  const password = passwordIn(field);
  if (password === null) return;
  const { every, keep } = Object.fromEntries(new FormData(field));
  field.reset();
  await setPlan(api, "", { every, keep: Number(keep), password }, "AMC makes the first copy within ten minutes.");
}
async function setPlan(api, end, body, said) {
  const list = await apiNativeRequest(`${PATH}/plan${end}`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });
  api.shut();
  note(api, "copies", list);
  api.toast(said);
}

const MOST = 5;
/** The newest copies in the folder. Older ones stay there, and AMC deletes none of them. */
const listed = ({ copies: all }) => html`${table(["Made", "Size", "Name", "What you can do"], all.slice(0, MOST).map(({ file, madeTs, bytes }) => [
  time(madeTs), `${(bytes / 1_000_000).toLocaleString("en-GB", { maximumFractionDigits: 1 })} MB`, html`<code data-named>${file}</code>`,
  html`${btn("Try it", { act: "copies-trying", val: file })} ${btn("Get it back", { act: "copies-back", val: file, quiet: true })}`]))}
  ${all.length > MOST && html`<p class="s-hidden">${all.length - MOST} older ${all.length - MOST === 1 ? "copy is" : "copies are"} in the folder.</p>`}`;

const passwordOf = (file) => html`<form class="s-form" data-act="copies-try" data-val="${file}" autocomplete="off">
  <label for="copy-old">Password of this copy</label>
  <input id="copy-old" name="password" type="password" autocomplete="off" required maxlength="1024">
  <div class="actions"><button type="submit" class="btn go">Try it</button>${close("Cancel")}</div></form>`;

async function attempt(file, field, api) {
  const word = field.elements.namedItem("password"), password = word.value;
  word.value = "";
  const { files, madeTs, current, summary } = await apiNativeRequest(`${PATH}/try`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { file, password } });
  api.shut();
  note(api, "copies", { made: `${summary ?? "The copy opens."} AMC opened the copy of ${time(madeTs)} and compared all ${files.toLocaleString("en-GB")} files.${
    current ? "" : " It is older than the rules or holds that count now, so AMC gives its files back for reading only."}` });
  api.toast("The copy opens with this password.");
}

export const copies = {
  id: "copies", group: "records",
  load: async (me) => {
    const [last, list] = await Promise.all([canMeasure(me) ? apiGet("/ops/backup/status") : undefined, isOwner(me) ? apiNativeRequest(PATH) : undefined]);
    return { last, ...list };
  },
  lines: (data, { me }) => [
    { title: "Copies", text: `${lastCopy(data, me)} Keep one on another computer.`, result: data?.made,
      control: isOwner(me) ? btn(data?.making ? "Making a copy…" : "Make a copy", { act: "copies-ask", icon: "save", busy: data?.making }) : btn("How to make a copy", { act: "copies-how" }), find: "backup restore save move export" },
    ...(isOwner(me) && data?.copies ? [{ title: "Copies by themselves", text: planned(data), find: "automatic backup schedule daily weekly plan", control: btn(data.plan ? "Change it" : "Set it up", { act: "copies-plan-ask", off: data.plan === "locked" }) }] : []),
    ...(canMeasure(me) ? [{ title: "Space for records", text: "This reads the stored files and can take a while.", result: data?.space, control: btn("Measure space", { act: "copies-measure" }), find: "disk size storage megabytes full" }] : [])
  ],
  more: (data) => html`${data?.copies?.length > 0 && listed(data)}${cmd("amc backup create", "Makes a locked copy. It asks for a password.")}
    ${cmd("amc backup try <name>", "Opens a copy and compares every file.")}${cmd("amc maintenance stats", "How much space AMC uses.")}`,
  acts: {
    "copies-ask": (_, __, api) => api.ask("Make a copy", "The copy holds what AMC keeps in this folder: records, chats, rules and the locked keys. Your own files are not in it, and neither is what you saved for all your folders, such as keys of AI companies, skills and tool programs. To read the chats in it on another computer, you also need the passphrase of this workspace. The copy goes into the folder “AMC copies” in your home folder. You can keep working while AMC makes the copy.", form),
    "copies-make": make,
    "copies-plan-ask": (_, __, api) => api.ask("Copies by themselves", `While AMC runs, it puts a locked copy into the folder “AMC copies” and reads it back. It deletes only older copies that it made this way. ${RECOVERY} You can keep working while AMC makes a copy.`, planForm(api.state.data.copies.plan)),
    "copies-plan": plan,
    "copies-plan-end": (_, __, api) => setPlan(api, "/end", {}, "AMC makes no more copies by itself. The ones that are there stay."),
    "copies-trying": (file, _, api) => api.ask("Try this copy", html`AMC opens <bdi data-named>${file}</bdi> and compares every file in it. It changes nothing.`, passwordOf(file)),
    "copies-try": attempt,
    "copies-back": (file, _, api) => api.ask("Get the files back", "In a terminal, in a folder where AMC works. AMC asks for the password of the copy and puts the files into a new folder, to read them. The words of the chats also need the passphrase of the workspace that was copied. Nothing here changes.",
      html`${command(`amc backup open ${file}`, "The copy lies on this computer.", true)}${command("amc backup open path/to/copy.amcbackup", "Another place or another computer.")}${close()}`),
    "copies-how": (_, __, api) => api.ask("Make a copy", "Only the owner can make one here. In a terminal, on the computer where AMC runs, AMC asks for the password.",
      html`${command("amc backup create", "Run in the workspace. This makes a locked copy.")}${command("amc backup list", "Shows the copies and their names.")}${close()}`),
    async "copies-measure"(_, __, api) {
      api.say("Measuring space…");
      note(api, "copies", { space: space(await apiGet("/ops/maintenance/stats").catch(() => null)) });
    }
  }
};
