// The fence around the commands of an AI: a try of it, and the way to try a command of one's own.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { canMeasure } from "../facts.js";
import { note } from "./note.js";

export const fence = {
  id: "fence", group: "rules",
  lines: (data, { me }) => canMeasure(me) ? [{ title: "The fence around commands", result: data?.sentence, control: btn("Try the fence", { act: "fence-try", off: data?.busy }),
    text: "AMC runs three harmless commands inside the fence and shows what it stopped.", find: "sandbox bash shell terminal safe isolation network test" }] : [],
  more: (data) => html`<p>Closed for commands: Git's hooks and settings, and the folders from which an editor or another assistant starts programs. A command can still commit, when this folder knows your name. It can change <code>package.json</code>. Look at such a change before you run it yourself.</p>
    ${data?.tries?.length > 0 && html`<div class="card">${table(["What AMC tried", "What happened"], data.tries.map((one) => [one.title, one.sentence]))}</div>`}
    ${cmd("amc sandbox try -- npm test", "Runs a command of your own inside the same fence. Write it after the two lines.")}`,
  acts: {
    async "fence-try"(_, __, api) {
      note(api, "fence", { busy: true, sentence: "This takes a few seconds…", tries: [] });
      const found = await apiNativeRequest("/api/v1/fence/try", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: {} })
        .catch((error) => ({ sentence: error.message, tries: [] }));
      note(api, "fence", { ...found, busy: false });
    }
  }
};
