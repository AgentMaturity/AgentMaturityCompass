// Copies of the workspace, and the space its records take up.
import { apiGet } from "../../api.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { close, command } from "../../self/parts.js";
import { backup, canMeasure, space } from "../facts.js";
import { note } from "./note.js";

const MAKE = "amc backup create --workspace . --out copy.amcbackup";
const VERIFY = "amc backup verify copy.amcbackup";
const TRUST = "An unknown signing key can leave an unchanged copy marked untrusted. Use --pubkey with a key you trust.";

const lastCopy = (data, me) => !canMeasure(me) ? "An owner or operator can check the last copy." : data === undefined ? "Looking for a copy…" : backup(data?.last);

export const copies = {
  id: "copies", group: "records",
  load: async (me) => canMeasure(me) ? { last: await apiGet("/ops/backup/status") } : {},
  lines: (data, { me }) => [
    { title: "Copies", text: `${lastCopy(data, me)} Keep one on another computer.`, control: btn("How to make a copy", { act: "copies-how" }), find: "backup restore save move export" },
    ...(canMeasure(me) ? [{ title: "Space for records", text: "This reads the stored files and can take a while.", result: data?.space, control: btn("Measure space", { act: "copies-measure" }), find: "disk size storage megabytes full" }] : [])
  ],
  more: () => html`${cmd(MAKE, "Makes a locked copy. AMC_BACKUP_PASSPHRASE_FILE names the file with its password.")}
    ${cmd(VERIFY, `Checks that copy with the same password. ${TRUST}`)}${cmd("amc maintenance stats", "How much space AMC uses.")}`,
  acts: {
    "copies-how": (_, __, api) => api.ask("Make a copy", "This works only in the terminal, on the computer where AMC runs. First write a password into a private file outside the workspace. Keep it away from the copy. Without it, nobody can open the copy.",
      html`${command("export AMC_BACKUP_PASSPHRASE_FILE=password.txt", "Replace password.txt with the path to that file.")}
        ${command(MAKE, "Run in the workspace. This makes a locked copy.")}${command(VERIFY, TRUST)}${close()}`),
    async "copies-measure"(_, __, api) {
      api.say("Measuring space…");
      note(api, "copies", { space: space(await apiGet("/ops/maintenance/stats").catch(() => null)) });
    }
  }
};
