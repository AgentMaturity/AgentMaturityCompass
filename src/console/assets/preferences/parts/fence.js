// The fence around the commands of an AI: a try of it, the way to try a command of one's own, what builds downloaded, and
// which web sites commands reached.
import { apiNativeRequest } from "../../api.js";
import { stamp } from "../../home/facts.js";
import { readApi } from "../../hpKit.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { canMeasure } from "../facts.js";
import { note } from "./note.js";

/** The list, and under Pro what AMC allowed and since when. */
const reachedView = ({ gaps = [], sites = [], more = 0, allowed = [] }) => html`${gaps.map((gap) => html`<p>${gap}</p>`)}
  ${sites.length > 0 && html`<div class="card">${table(["Web site", "What happened", "Last time"], sites.map((one) => [one.port === 443 ? one.site : `${one.site}:${one.port}`, one.what, stamp(one.lastAt)]))}</div>`}
  ${more > 0 && html`<p>There were ${more} more.</p>`}
  ${allowed.length > 0 && html`<div class="card pro">${table(["Since", "What the signed rules allowed to commands"], allowed.map((one) => [stamp(one.since), one.sites.join(", ") || "No web site"]))}</div>`}`;

export const fence = {
  id: "fence", group: "rules",
  load: async (me) => canMeasure(me) ? { downloads: await readApi("/api/v1/fence/downloads").catch(() => null) } : {},
  lines: (data, { me }) => [...(canMeasure(me) ? [{ title: "The fence around commands", result: data?.sentence, control: btn("Try the fence", { act: "fence-try" }),
    text: "AMC runs three harmless commands inside the fence and shows what it stopped.", find: "sandbox bash shell terminal safe isolation network test" },
  { title: "Downloads of commands", result: data?.emptied, text: `${data?.downloads === undefined ? "Looking…" : data.downloads?.sentence ?? "AMC cannot read the size now."}${data?.downloads?.bytes > 0 ? " The next build uses them again, so it is quick." : ""}`,
    control: (data?.downloads?.bytes > 0 || data?.emptied) && btn("Empty it", { act: "fence-empty" }), find: "cache npm packages space disk build clean delete" }] : []),
  { title: "What commands reached", result: data?.reached?.sentence, text: "The web sites that commands and web tools reached or wanted to reach in the last 7 days. AMC reads its signed records for it.",
    control: btn("Show the list", { act: "fence-reached" }), find: "network traffic egress web sites hosts domains log audit internet" }],
  more: (data) => html`${data?.reached && reachedView(data.reached)}<p>Closed for commands: Git's hooks and settings, and the folders from which an editor or another assistant starts programs. A command can still commit, when this folder knows your name. It can change <code>package.json</code>. Look at such a change before you run it yourself.</p>
    ${data?.tries?.length > 0 && html`<div class="card">${table(["What AMC tried", "What happened"], data.tries.map((one) => [one.title, one.sentence]))}</div>`}
    ${cmd("amc sandbox try -- npm test", "Runs a command of your own inside the same fence. Write it after --.")}`,
  acts: {
    async "fence-reached"(_, __, api) {
      if (api.state.data?.fence?.reached?.busy) return;
      note(api, "fence", { reached: { busy: true, sentence: "AMC reads its records…" } });
      note(api, "fence", { reached: await readApi("/api/v1/fence/reached").catch((error) => ({ sentence: error.message })) });
    },
    // The button stays on while it works, or the keyboard would lose its place.
    async "fence-try"(_, __, api) {
      if (api.state.data?.fence?.busy) return;
      note(api, "fence", { busy: true, sentence: "This takes a few seconds…", tries: [] });
      const found = await apiNativeRequest("/api/v1/fence/try", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: {} })
        .catch((error) => ({ sentence: error.message, tries: [] }));
      note(api, "fence", { ...found, busy: false });
    },
    "fence-empty": (_, __, api) => api.ask("Empty the downloads of commands?", "The next build downloads what it needs again. Nothing in your project changes.",
      html`${btn("Empty it", { act: "fence-empty-now" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`),
    async "fence-empty-now"(_, __, api) {
      api.shut();
      note(api, "fence", { emptied: "AMC empties the folder…" });
      const found = await apiNativeRequest("/api/v1/fence/downloads/empty", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: {} })
        .then(({ sentence }) => ({ emptied: sentence, downloads: { bytes: 0, sentence: "Commands have left no downloads here." } }), (error) => ({ emptied: error.message }));
      note(api, "fence", found); // the button stays, so the keyboard keeps its place
    }
  }
};
